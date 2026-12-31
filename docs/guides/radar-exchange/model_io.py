"""Minimal deterministic persistence model for exercising the proposed NiB interface."""

import argparse
from pathlib import Path

import numpy as np
import xarray as xr


def forecast(ds, field, steps):
    a = ds[field]
    grids = [("time", "y", "x"), ("time", "latitude", "longitude")]
    if a.dims not in grids or not a.sizes["time"]:
        raise ValueError("Expected nonempty time and two spatial axes")
    for key in ("units", "standard_name", "long_name", "grid_mapping"):
        if not a.attrs.get(key):
            raise ValueError(f"{field}: missing {key}")
    if a.attrs["grid_mapping"] not in ds:
        raise ValueError("Unresolved grid_mapping")
    dt = ds.attrs["cadence_seconds"]
    if not isinstance(dt, (int, np.integer)) or dt <= 0 or steps < 1:
        raise ValueError("Expected positive integer cadence and forecast steps")
    if ds.time.dtype.kind != "M" or np.isnat(ds.time.values).any():
        raise ValueError("Expected decoded UTC observation times")
    if not np.all(np.diff(ds.time.values) == np.timedelta64(int(dt), "s")):
        raise ValueError("This example expects consecutive observations")
    ref = ds.time.values[-1]
    leads = np.arange(1, steps + 1) * np.timedelta64(int(dt), "s")
    # Replace this persistence baseline with model inference, preserving output units.
    values = np.repeat(a.isel(time=-1).values[None], steps, axis=0)
    out = ds[[a.attrs["grid_mapping"]]].copy()
    for k in (*a.dims[1:], "latitude", "longitude"):
        out = out.assign_coords({k: ds[k]})
    out = out.assign_coords(
        time=ref + leads, lead_time=("time", leads), forecast_reference_time=ref
    )
    out.time.attrs["standard_name"] = "time"
    out.lead_time.attrs["standard_name"] = "forecast_period"
    out.forecast_reference_time.attrs["standard_name"] = "forecast_reference_time"
    out[field] = (
        a.dims,
        values,
        {
            k: a.attrs[k]
            for k in [
                "units",
                "standard_name",
                "long_name",
                "grid_mapping",
                "undetect_value",
            ]
            if k in a.attrs
        },
    )
    out.attrs = {
        k: ds.attrs[k]
        for k in ["nib_spec_version", "source_product", "cadence_seconds"]
    }
    out.attrs.update(
        model_name="persistence_demo",
        model_version="0.1.0",
        forecast_product={
            "reflectivity": "composite_reflectivity",
            "rain_rate": "precipitation_rate",
            "dbz": "radar_reflectivity",
            "vmi": "vertical_maximum_intensity",
        }.get(field, field),
    )
    return out


def run(src, dst, field, steps):
    with xr.open_zarr(src, chunks=None) as ds:
        result = forecast(ds, field, steps).load()
    result.to_zarr(
        dst,
        mode="w-",
        zarr_format=2,
        consolidated=True,
        encoding={"lead_time": {"units": "seconds", "dtype": "int64"}},
    )
    with xr.open_zarr(dst, chunks=None, decode_timedelta=True) as saved:
        xr.testing.assert_identical(result, saved.load())
        np.testing.assert_array_equal(
            saved.time, saved.forecast_reference_time + saved.lead_time
        )
        print("PASS", field, saved[field].dims, saved[field].shape, dst)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--input-zarr", type=Path, required=True)
    p.add_argument("--output-zarr", type=Path, required=True)
    p.add_argument("--field", required=True)
    p.add_argument("--forecast-steps", type=int, default=2)
    args = p.parse_args()
    run(args.input_zarr, args.output_zarr, args.field, args.forecast_steps)
