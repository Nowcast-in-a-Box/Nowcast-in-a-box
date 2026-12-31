"""Build tiny, wholly synthetic radar examples without external data."""

import argparse
from pathlib import Path

import numpy as np
import xarray as xr
from pyproj import CRS, Transformer


def sample(profile):
    step = {"dmi": 600, "dpc": 300, "cma": 360}[profile]
    name = {"dmi": "dbz", "dpc": "rain_rate", "cma": "reflectivity"}[profile]
    ds = xr.Dataset(
        attrs=dict(
            nib_spec_version="0.1.0-draft",
            source_product="synthetic_" + profile,
            cadence_seconds=step,
            license="CC0-1.0",
            description="Synthetic exercise only",
        )
    )
    times = np.datetime64("2025-01-01T00:00:00", "ns") + np.arange(6) * np.timedelta64(
        step, "s"
    )
    ds.coords["time"] = ("time", times, {"standard_name": "time", "axis": "T"})
    if profile == "cma":
        crs = CRS.from_epsg(4326)
        dims = ("latitude", "longitude")
        lat = 31 + np.arange(8) / 100
        lon = 117 + np.arange(10) / 100
    else:
        crs = CRS.from_proj4(
            (
                "+proj=stere +lat_0=56 +lon_0=10.5666"
                if profile == "dmi"
                else "+proj=tmerc +lat_0=42 +lon_0=12.5"
            )
            + " +datum=WGS84 +units=m"
        )
        dims = ("y", "x")
        for k, size in zip(dims, [8, 10]):
            ds.coords[k] = (
                k,
                np.arange(size, dtype=float) * (500 if profile == "dmi" else 1000),
                dict(
                    units="m",
                    standard_name=f"projection_{k}_coordinate",
                    axis=k.upper(),
                ),
            )
        lon, lat = Transformer.from_crs(crs, 4326, always_xy=True).transform(
            *np.meshgrid(ds.x, ds.y)
        )
    ds["crs"] = xr.DataArray(np.int32(0), attrs=crs.to_cf())
    for k, data, unit in [
        ("latitude", lat, "degrees_north"),
        ("longitude", lon, "degrees_east"),
    ]:
        ds.coords[k] = (
            dims if data.ndim == 2 else (k,),
            data,
            dict(standard_name=k, units=unit),
        )
    rain = profile == "dpc"
    meta = dict(
        standard_name="rainfall_rate" if rain else "equivalent_reflectivity_factor",
        long_name="Synthetic rainfall rate" if rain else "Synthetic radar reflectivity",
        units="mm h-1" if rain else "dBZ",
        grid_mapping="crs",
    )
    values = np.arange(480, dtype="f4").reshape(6, 8, 10) % 31
    values[:, 0, 0] = np.nan
    if profile == "dmi":
        meta["undetect_value"] = -32.0
        values[:, 1, 1] = -32
    ds[name] = (("time",) + dims, values, meta)
    return ds


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("folder", type=Path)
    args = p.parse_args()
    for profile in ("dmi", "dpc", "cma"):
        dst = args.folder / profile / "observations.zarr"
        sample(profile).to_zarr(dst, mode="w-", zarr_format=2, consolidated=True)
        print(dst)
