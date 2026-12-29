"""Translate a synthetic packed radar array into decoded NiB observations.

The fixture uses HDF5 for teaching. It is deliberately not an ODIM reader.
"""

import argparse
from pathlib import Path

import h5py
import numpy as np
import xarray as xr

from synthetic import sample
from validate import validate


def generate(path):
    ds = sample("dmi")
    raw = np.arange(480, dtype=np.uint16).reshape(6, 8, 10) % 120 + 65
    raw[:, 0, 0] = 255
    raw[:, 1, 1] = 0
    raw[:, 1, 2] = 100
    with h5py.File(path, "x") as f:
        f.attrs["source_product"] = ds.source_product
        f.attrs["cadence_seconds"] = ds.cadence_seconds
        f.attrs["crs_wkt"] = ds.crs.attrs["crs_wkt"]
        f.create_dataset(
            "utc_seconds", data=ds.time.values.astype("datetime64[s]").astype("i8")
        )
        for k in ("x", "y"):
            f.create_dataset(k, data=ds[k].values)
        v = f.create_dataset("DBZH", data=raw.astype("u1"))
        v.attrs.update(dict(gain=0.5, offset=-32.0, nodata=255, undetect=0))


def convert(path):
    from pyproj import CRS, Transformer

    with h5py.File(path, "r") as f:
        crs = CRS.from_wkt(f.attrs["crs_wkt"])
        ds = xr.Dataset(
            attrs=dict(
                nib_spec_version="0.1.0-draft",
                source_product=f.attrs["source_product"],
                cadence_seconds=int(f.attrs["cadence_seconds"]),
            )
        )
        ds.coords["time"] = (
            "time",
            f["utc_seconds"][:].astype("datetime64[s]").astype("datetime64[ns]"),
            dict(standard_name="time", axis="T"),
        )
        for k in ("x", "y"):
            ds.coords[k] = (
                k,
                f[k][:],
                dict(
                    units="m",
                    axis=k.upper(),
                    standard_name=f"projection_{k}_coordinate",
                ),
            )
        lon, lat = Transformer.from_crs(crs, 4326, always_xy=True).transform(
            *np.meshgrid(ds.x, ds.y)
        )
        ds.coords["latitude"] = (
            ("y", "x"),
            lat,
            dict(units="degrees_north", standard_name="latitude"),
        )
        ds.coords["longitude"] = (
            ("y", "x"),
            lon,
            dict(units="degrees_east", standard_name="longitude"),
        )
        ds["crs"] = xr.DataArray(np.int32(0), attrs=crs.to_cf())
        raw = f["DBZH"][:]
        h = f["DBZH"].attrs
        fill, no_echo = int(h["nodata"]), int(h["undetect"])
        gain, offset = float(h["gain"]), float(h["offset"])
        if fill == no_echo or not np.isfinite([gain, offset]).all() or gain == 0:
            raise ValueError("Invalid encoding or ambiguous missing and no-echo codes")
        values = (raw.astype("f8") * gain + offset).astype("f4")
        values[raw == fill] = np.nan
        ds["dbz"] = (
            ("time", "y", "x"),
            values,
            dict(
                standard_name="equivalent_reflectivity_factor",
                long_name="Radar reflectivity",
                units="dBZ",
                grid_mapping="crs",
                source_variable="DBZH",
                source_fill_value=fill,
                undetect_value=no_echo * gain + offset,
            ),
        )
    issues = validate(ds, "observations")
    if issues:
        raise ValueError("\n".join(issues))
    return ds


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("source", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument(
        "--generate", action="store_true", help="Create the teaching fixture first"
    )
    args = p.parse_args()
    if args.generate:
        generate(args.source)
    result = convert(args.source)
    result.to_zarr(args.output, mode="w-", zarr_format=2, consolidated=True)
    with xr.open_zarr(args.output, chunks=None) as saved:
        xr.testing.assert_identical(result, saved.load())
    print("PASS", args.output, result.dbz.shape)
