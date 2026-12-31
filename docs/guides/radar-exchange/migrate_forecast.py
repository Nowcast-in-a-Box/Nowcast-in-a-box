"""Convert a local NiB prototype forecast into a new time-indexed store."""

import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import xarray as xr
from validate import validate


def normalize(ds):
    """Keep original values and coordinates. Refuse ambiguous model or time metadata."""
    out = ds.copy(deep=False)
    if "lead_time" in ds.dims:
        if (
            "time" in ds.dims
            or "time" not in ds.coords
            or ds.time.dims != ("lead_time",)
        ):
            raise ValueError("expected valid time indexed by lead_time")
        out = out.swap_dims({"lead_time": "time"})
    if "member" in out.dims:
        if "ensemble_member" in out.dims or "ensemble_member" in out:
            raise ValueError("conflicting member dimensions")
        out = out.rename({"member": "ensemble_member"})
    old = out.attrs.pop("model_id", None)
    if old is not None and out.attrs.setdefault("model_name", old) != old:
        raise ValueError("model_name and model_id disagree")
    if "cadence_seconds" not in out.attrs:
        if "time" not in out.coords or out.time.dtype.kind != "M" or out.time.size < 2:
            raise ValueError(
                "cannot infer cadence_seconds without two or more valid times"
            )
        gaps = np.diff(out.time.values)
        second = np.timedelta64(1, "s")
        if (
            not np.all(gaps == gaps[0])
            or gaps[0] <= np.timedelta64(0, "s")
            or gaps[0] % second != np.timedelta64(0, "s")
        ):
            raise ValueError("cannot infer a regular whole-second cadence")
        out.attrs["cadence_seconds"] = int(gaps[0] // second)
    if "forecast_product" not in out.attrs:
        products = {
            "reflectivity": "composite_reflectivity",
            "rain_rate": "precipitation_rate",
            "dbz": "radar_reflectivity",
            "vmi": "vertical_maximum_intensity",
        }
        fields = [
            k for k, v in out.data_vars.items() if "time" in v.dims and v.ndim >= 3
        ]
        if len(fields) != 1 or fields[0] not in products:
            raise ValueError("set forecast_product explicitly for this output")
        out.attrs["forecast_product"] = products[fields[0]]
    issues = validate(out, "forecast")
    if issues:
        raise ValueError("\n".join(issues))
    return out


def convert(source, destination):
    source = Path(source).resolve(strict=True)
    destination = Path(destination).resolve()
    if destination.exists():
        raise FileExistsError(destination)
    if source in destination.parents:
        raise ValueError("write outside the source store")
    with xr.open_zarr(source, chunks=None, decode_timedelta=True) as ds:
        result = normalize(ds).drop_encoding()
        destination.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=destination.parent) as folder:
            path = Path(folder) / "forecast.zarr"
            result.to_zarr(
                path,
                mode="w-",
                zarr_format=2,
                consolidated=True,
                encoding={"lead_time": {"units": "seconds", "dtype": "int64"}},
            )
            with xr.open_zarr(path, chunks=None, decode_timedelta=True) as check:
                xr.testing.assert_identical(result, check.load())
            path.rename(destination)
    print("PASS", destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    convert(args.source, args.destination)
