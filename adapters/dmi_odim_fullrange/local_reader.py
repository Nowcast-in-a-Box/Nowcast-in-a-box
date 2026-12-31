"""Read locally cached DMI composite fullRange OPERA ODIM HDF5 files.

Supply local HDF5 files from the DMI composite collection.
This reader accepts only the homogeneous fullRange product: 500 m DBZH
composites at a 10-minute cadence.
"""

from __future__ import annotations

import datetime as dt
from pathlib import Path

import numpy as np
import xarray as xr
from pyproj import CRS, Transformer

from interfaces.data import (
    ChannelSpec,
    DataCapabilities,
    DataRequest,
    DeclaredDataAdapter,
    SpatialSpec,
    VariableSpec,
    bundle_from_parts,
    loader_config,
)
from interfaces.errors import ConstraintError

ID = "dmi_odim_fullrange"
CADENCE_MINUTES = 10
VARIABLE = "dbz"


def _text(value) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8")
    if isinstance(value, np.ndarray):
        return _text(value.reshape(-1)[0])
    return str(value)


def _number(value) -> float:
    return float(np.asarray(value).reshape(-1)[0])


def _stamp(value: dt.datetime) -> str:
    return value.replace(tzinfo=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_time(what) -> dt.datetime:
    date = _text(what["date"])
    time = _text(what["time"]).zfill(6)
    observed = dt.datetime.strptime(date + time, "%Y%m%d%H%M%S")
    # DMI's item timestamp is the nominal scan slot. A file may record a few
    # seconds after that slot internally (e.g. 09:20:01); normalise only the
    # seconds, while retaining the homogeneous 10-minute fullRange cadence.
    if observed.minute % CADENCE_MINUTES:
        raise ConstraintError(
            f"DMI fullRange file has an unexpected minute: {observed.isoformat()}"
        )
    return observed.replace(second=0, microsecond=0)


def _dmi_files(directory: Path) -> dict[dt.datetime, Path]:
    import h5py

    found: dict[dt.datetime, Path] = {}
    for path in sorted(directory.glob("*.h5")):
        with h5py.File(path, "r") as handle:
            if "what" not in handle or "dataset1/data1/data" not in handle:
                continue
            what = handle["what"].attrs
            if (
                _text(what.get("object", "")) != "COMP"
                or _text(what.get("product", "")) != "DBZH"
            ):
                continue
            timestamp = _parse_time(what)
            if timestamp in found:
                raise ConstraintError(
                    f"Duplicate DMI composite timestamp: {_stamp(timestamp)}"
                )
            found[timestamp] = path
    if not found:
        raise FileNotFoundError(f"No DMI COMP/DBZH *.h5 files found under {directory}")
    return found


def _projected_axes(
    where, shape: tuple[int, int]
) -> tuple[np.ndarray, np.ndarray, str]:
    projdef = _text(where["projdef"])
    crs = CRS.from_user_input(projdef)
    transformer = Transformer.from_crs(4326, crs, always_xy=True)
    upper_left_x, upper_left_y = transformer.transform(
        _number(where["UL_lon"]), _number(where["UL_lat"])
    )
    y_size, x_size = shape
    x_scale, y_scale = _number(where["xscale"]), _number(where["yscale"])
    x = upper_left_x + (np.arange(x_size, dtype=float) + 0.5) * x_scale
    y = upper_left_y - (np.arange(y_size, dtype=float) + 0.5) * y_scale
    return x, y, crs.to_wkt()


def _crop_slices(
    x: np.ndarray, y: np.ndarray, crs_wkt: str, bbox: tuple[float, float, float, float]
) -> tuple[slice, slice]:
    west, south, east, north = bbox
    crs = CRS.from_wkt(crs_wkt)
    xmin, ymin, xmax, ymax = Transformer.from_crs(
        4326, crs, always_xy=True
    ).transform_bounds(west, south, east, north, densify_pts=41)
    cols = np.flatnonzero((x >= xmin) & (x <= xmax))
    rows = np.flatnonzero((y >= ymin) & (y <= ymax))
    if not cols.size or not rows.size:
        raise ConstraintError(
            f"DMI fullRange grid has no cells inside bbox {list(bbox)}"
        )
    return slice(int(rows.min()), int(rows.max()) + 1), slice(
        int(cols.min()), int(cols.max()) + 1
    )


class Source(DeclaredDataAdapter):
    def inspect_sample(self, root):
        import h5py

        path = next(root.glob("*.h5"))
        with h5py.File(path, "r") as handle:
            return {
                "sample": path.name,
                "value": _stamp(_parse_time(handle["what"].attrs)),
            }

    CAPABILITIES = DataCapabilities(
        id=ID,
        version="0.1.0",
        title="DMI composite fullRange OPERA ODIM",
        instrument="radar composite",
        channels=ChannelSpec(
            "closed", (VariableSpec(VARIABLE, "radar_reflectivity", "dBZ"),)
        ),
        spatial=SpatialSpec(crop=True),
        native_cadence_minutes=CADENCE_MINUTES,
        formats=("hdf5",),
    )

    def validate(self, request: DataRequest) -> None:
        super().validate(request)
        if request.interval_minutes != CADENCE_MINUTES:
            raise ConstraintError(
                "DMI fullRange requires interval_minutes: 10; do not mix it with Doppler-range"
            )

    def load(self, request: DataRequest):
        self.validate(request)
        directory = Path(loader_config(request)["data_dir"])
        available = _dmi_files(directory)
        initial = dt.datetime.fromisoformat(request.initial_time.replace("Z", "+00:00"))
        if initial.tzinfo is None:
            initial = initial.replace(tzinfo=dt.timezone.utc)
        initial = initial.astimezone(dt.timezone.utc).replace(tzinfo=None)
        wanted = [
            initial - dt.timedelta(minutes=CADENCE_MINUTES * index)
            for index in range(request.history_steps - 1, -1, -1)
        ]
        missing = [stamp for stamp in wanted if stamp not in available]
        if missing:
            raise FileNotFoundError(
                "Missing DMI fullRange frames: "
                + ", ".join(_stamp(value) for value in missing)
            )

        import h5py

        data, source_files, stats = {}, {}, []
        first_grid = None
        for timestamp in wanted:
            path = available[timestamp]
            with h5py.File(path, "r") as handle:
                root_what, where = handle["what"].attrs, handle["where"].attrs
                raw = np.asarray(handle["dataset1/data1/data"], dtype=np.float32)
                quantity = _text(handle["dataset1/data1"].attrs.get("quantity", ""))
                if quantity != "DBZH":
                    raise ConstraintError(
                        f"{path.name} has data quantity {quantity!r}, expected 'DBZH'"
                    )
                gain, offset, nodata = (
                    _number(root_what["gain"]),
                    _number(root_what["offset"]),
                    _number(root_what["nodata"]),
                )
                x, y, crs_wkt = _projected_axes(where, raw.shape)
                if first_grid is None:
                    rows, cols = _crop_slices(x, y, crs_wkt, request.bbox)
                    first_grid = (x[cols], y[rows], crs_wkt, rows, cols)
                grid_x, grid_y, grid_crs, rows, cols = first_grid
                if (
                    grid_crs != crs_wkt
                    or not np.array_equal(grid_x, x[cols])
                    or not np.array_equal(grid_y, y[rows])
                ):
                    raise ConstraintError(f"DMI grid shape changed in {path.name}")
                values = raw * gain + offset
                values[raw == nodata] = np.nan
                values = values[rows, cols]
                field = xr.DataArray(
                    values.astype(np.float32, copy=False),
                    dims=("y", "x"),
                    coords={
                        "y": ("y", grid_y, {"units": "m", "axis": "Y"}),
                        "x": ("x", grid_x, {"units": "m", "axis": "X"}),
                        "crs": ((), 0, {"crs_wkt": grid_crs, "spatial_ref": grid_crs}),
                    },
                    attrs={
                        "units": "dBZ",
                        "grid_mapping": "crs",
                        "source_quantity": "DBZH",
                        "gain": gain,
                        "offset": offset,
                        "nodata_raw": nodata,
                        "undetect_raw": _number(root_what.get("undetect", 0)),
                    },
                )
            key = _stamp(timestamp)
            finite = np.isfinite(values)
            data[key] = {VARIABLE: field}
            source_files[key] = {VARIABLE: [str(path)]}
            stats.append(
                {
                    "time": key,
                    "shape": list(values.shape),
                    "valid_fraction": float(finite.mean()),
                }
            )

        grid_x, grid_y, grid_crs, _rows, _cols = first_grid
        caps = self.capabilities()
        return bundle_from_parts(
            caps.id,
            request,
            data,
            source_files,
            {
                "loader_module": "adapters.dmi_odim_fullrange.local_reader",
                "version": caps.version,
                "scan_type": "fullRange",
                "native_product": "DMI composite COMP/DBZH",
                "n_times": len(data),
                "n_channel_fields": len(data),
                "context_times": [_stamp(value) for value in wanted],
                "init_time": _stamp(wanted[-1]),
                "grid": {
                    "crs_wkt": grid_crs,
                    "shape": [len(grid_y), len(grid_x)],
                    "xscale_m": 500,
                    "yscale_m": 500,
                },
                "frame_stats": stats,
                "nodata_policy": "ODIM raw nodata=255 converted to NaN",
                "undetect_policy": "ODIM raw undetect=0 retained as offset-derived -32 dBZ",
            },
        )


ADAPTER = Source()
