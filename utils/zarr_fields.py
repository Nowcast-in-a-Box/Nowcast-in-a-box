"""Consolidated Zarr v2 storage for projected radar model inputs and outputs.

The reader must have produced the declared model grid before this boundary.
No interpolation, unit conversion, temporal filling or model normalization occurs here.
"""

from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

from interfaces.fields import Observations
from utils.forecast_products import forecast_product
from utils.model_contract import utc, validate_field, validate_forecast


def _times(axis, count):
    if axis.attrs.get("calendar", "standard") not in (
        "standard",
        "gregorian",
        "proleptic_gregorian",
    ):
        raise ValueError("expected a Gregorian calendar")
    unit, base = axis.attrs["units"].split(" since ")
    seconds = {
        "days": 86400,
        "hours": 3600,
        "minutes": 60,
        "seconds": 1,
        "milliseconds": 1e-3,
        "microseconds": 1e-6,
        "nanoseconds": 1e-9,
    }
    origin = datetime.fromisoformat(base.strip().replace("Z", "+00:00"))
    if origin.tzinfo is None:
        origin = origin.replace(tzinfo=timezone.utc)
    origin = origin.astimezone(timezone.utc)
    result = []
    for value in axis[-count:]:
        offset = float(value) * seconds[unit]
        if not np.isfinite(offset) or not offset.is_integer():
            raise ValueError("model input requires whole-second offsets")
        result.append(
            (origin + timedelta(seconds=offset)).isoformat().replace("+00:00", "Z")
        )
    return tuple(result)


def _array(group, name, dims):
    a = group[name]
    if tuple(a.attrs.get("_ARRAY_DIMENSIONS", ())) != dims or a.ndim != len(dims):
        raise ValueError(f"{name} requires dimensions {dims}")
    if "scale_factor" in a.attrs or "add_offset" in a.attrs:
        raise ValueError(f"decode {name} before model input")
    return a


class ZarrFields:
    """Read a single field for a declared model and retain its coordinate metadata."""

    def __init__(self, path, variable):
        import zarr

        group = zarr.open_consolidated(str(path), mode="r")
        if group.attrs["nib_spec_version"] != "0.1.0-draft":
            raise ValueError("unsupported NiB Zarr version")
        if "forecast_reference_time" in group or "lead_time" in group:
            raise ValueError("expected observations, received a forecast")
        self.group = group
        self.variable = variable
        self.data = _array(group, variable, ("time", "y", "x"))
        self.crs = _array(group, "crs", ())
        if (
            self.data.attrs["grid_mapping"] != "crs"
            or not self.crs.attrs["grid_mapping_name"]
        ):
            raise ValueError("expected a reference to the projected CRS")
        if self.data.dtype != np.dtype("float32"):
            raise ValueError("expected decoded float32 values")
        for name in ("latitude", "longitude"):
            if _array(group, name, ("y", "x")).shape != self.data.shape[1:]:
                raise ValueError(f"incorrect {name} grid")
        self.order = {}
        self.grid = {"crs": self.crs.attrs["crs_wkt"], "axis_units": "m"}
        for name in ("x", "y"):
            axis = _array(group, name, (name,))
            if axis.attrs["units"] != "m" or axis.size < 2:
                raise ValueError("expected projected axes in metres")
            values = axis[:]
            order = slice(None, None, -1 if values[0] > values[-1] else 1)
            self.grid[name] = values[order].copy()
            self.order[name] = order
        self.axis = _array(group, "time", ("time",))
        if self.axis.size != self.data.shape[0]:
            raise ValueError("time and data lengths disagree")

    def observations(self, requirements):
        n = requirements.context_frames
        if n < 1 or n > self.axis.size:
            raise ValueError("insufficient history")
        if self.group.attrs["cadence_seconds"] != 60 * requirements.cadence_minutes:
            raise ValueError("cadence disagrees with model declaration")
        times = _times(self.axis, n)
        values = np.ascontiguousarray(
            self.data[-n:][:, self.order["y"], self.order["x"]]
        )
        if np.isinf(values).any():
            raise ValueError("represent missing data as NaN")
        field = Observations(
            self.group.attrs["source_product"],
            self.data.attrs.get("source_variable", self.variable),
            self.data.attrs["units"],
            values,
            times,
            self.grid.copy(),
            np.isnan(values),
        )
        validate_field(field)
        return field

    def write_forecast(self, path, forecast, observations, adapter):
        """Write one deterministic forecast on the input grid without overwriting a run."""
        import zarr
        from numcodecs import Zstd

        spec = adapter.output_specification()
        if (
            spec.grid != "input"
            or spec.variable_id != observations.variable_id
            or spec.units != observations.units
        ):
            raise ValueError("this writer requires the same grid, quantity and units")
        validate_forecast(forecast, spec, observations)
        leads = np.asarray(forecast.lead_minutes, dtype="i8") * 60
        if len(leads) < 2 or not np.all(np.diff(leads) == leads[1] - leads[0]):
            raise ValueError("expected at least two regularly spaced leads")
        ref = utc(forecast.init_time)
        if ref.microsecond:
            raise ValueError("expected a whole-second initialization")
        start = np.int64(ref.timestamp())
        info = adapter.capabilities()
        target = Path(path)
        if target.exists():
            raise FileExistsError(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=target.parent) as folder:
            tmp = Path(folder) / "forecast.zarr"
            modern = int(zarr.__version__.split(".")[0]) >= 3
            root = zarr.open_group(
                str(tmp), mode="w-", **({"zarr_format": 2} if modern else {})
            )
            root.attrs.update(
                nib_spec_version=self.group.attrs["nib_spec_version"],
                source_product=observations.source,
                forecast_product=forecast_product(spec.variable_id),
                model_name=info.id,
                model_version=info.version,
                cadence_seconds=int(leads[1] - leads[0]),
            )
            for key in ("license", "attribution"):
                if key in self.group.attrs:
                    root.attrs[key] = self.group.attrs[key]

            def put(name, array, dims, attrs):
                create = root.create_array if modern else root.create_dataset
                arr = create(
                    name,
                    data=np.asarray(array),
                    chunks=(1, *array.shape[1:]) if len(dims) == 3 else np.shape(array),
                    fill_value=None,
                    compressor=Zstd(level=3),
                )
                arr.attrs.update(dict(attrs, _ARRAY_DIMENSIONS=list(dims)))

            put("crs", self.crs[()], (), self.crs.attrs)
            for k in ("x", "y"):
                put(k, self.grid[k], (k,), self.group[k].attrs)
            for k in ("latitude", "longitude"):
                grid = self.group[k][:][self.order["y"], self.order["x"]]
                put(k, grid, ("y", "x"), self.group[k].attrs)
            clock = dict(
                units="seconds since 1970-01-01 00:00:00",
                calendar="proleptic_gregorian",
            )
            put(
                "forecast_reference_time",
                start,
                (),
                dict(clock, standard_name="forecast_reference_time"),
            )
            put("time", start + leads, ("time",), dict(clock, standard_name="time"))
            put(
                "lead_time",
                leads,
                ("time",),
                dict(units="seconds", standard_name="forecast_period"),
            )
            put(
                self.variable,
                np.where(forecast.mask, np.float32(np.nan), forecast.values),
                ("time", "y", "x"),
                dict(
                    units=forecast.units,
                    standard_name=self.data.attrs["standard_name"],
                    long_name="Forecast " + self.data.attrs["long_name"],
                    grid_mapping="crs",
                    coordinates="latitude longitude lead_time forecast_reference_time",
                ),
            )
            zarr.consolidate_metadata(str(tmp))
            tmp.rename(target)
