"""GPM IMERG Final, Source Cooperative bkr half-hourly Zarr v3 layout."""

from pathlib import Path

from interfaces.data import (
    ChannelSpec,
    DataCapabilities,
    SpatialSpec,
    VariableSpec,
    loader_config,
)
from utils.satellite_exchange import Satellite, times


class Source(Satellite):
    CAPABILITIES = DataCapabilities(
        "imerg_final",
        "0.1.0",
        "IMERG Final half-hourly",
        "GPM",
        ChannelSpec(
            "closed", (VariableSpec("rain_rate", "lwe_precipitation_rate", "mm h-1"),)
        ),
        SpatialSpec(crop=True),
        30,
        ("zarr",),
    )

    def inspect_sample(self, root):
        return {"sample": str(root / "zarr.json")}

    def read(self, r):
        import numpy as np
        import xarray as xr
        import zarr
        from pyproj import CRS

        root = Path(loader_config(r)["data_dir"])
        g = zarr.open_group(str(root), mode="r", use_consolidated=True)
        t = np.array([a.replace(tzinfo=None) for a in times(r)], dtype="datetime64[ns]")
        if g["time"].attrs.get("units") != "nanoseconds since 1970-01-01":
            raise ValueError("Unexpected IMERG time units")

        def required(name, key):
            if not (root / name / "c" / key).is_file():
                raise FileNotFoundError(f"Missing {name} chunk {key}")

        for k in ["latitude", "longitude"]:
            required(k, "0")
        lat, lon = g["latitude"][:], g["longitude"][:]
        w, s, e, n = r.bbox

        def extent(axis, low, high):
            idx = np.flatnonzero((axis >= low) & (axis <= high))
            if not idx.size:
                raise ValueError("No grid cells in requested area")
            return slice(idx[0], idx[-1] + 1)

        y, x = extent(lat, s, n), extent(lon, w, e)
        p = g["precipitation"]
        if p.chunks != (1, len(lat), len(lon)) or tuple(p.metadata.dimension_names) != (
            "time",
            "latitude",
            "longitude",
        ):
            raise ValueError("Unexpected IMERG grid or chunk layout")
        stamps = g["time"][:].astype("datetime64[ns]")
        frames = []
        for value in t:
            indices = np.flatnonzero(stamps == value)
            if len(indices) != 1:
                raise ValueError(f"Missing or ambiguous IMERG time {value}")
            i = int(indices[0])
            required("time", str(i // g["time"].chunks[0]))
            required("precipitation", f"{i}/0/0")
            frames.append(p[i, y, x])
        ds = xr.Dataset(
            coords={
                "time": (
                    "time",
                    t,
                    dict(standard_name="time", axis="T", bounds="time_bounds"),
                ),
                "latitude": (
                    "latitude",
                    lat[y],
                    dict(units="degrees_north", standard_name="latitude"),
                ),
                "longitude": (
                    "longitude",
                    lon[x],
                    dict(units="degrees_east", standard_name="longitude"),
                ),
            },
            attrs=dict(
                source_product="GPM IMERG Final half-hourly",
                source="https://data.source.coop/bkr/imerg/gpm_final.zarr/",
                nib_spec_version="0.1.0-draft",
                cadence_seconds=1800,
                time_convention="UTC interval start",
                metadata_note="Mean rate and interval inferred from product definition. Mirror version unverified.",
                crs_status="WGS 84 assumed for demo, datum unverified",
            ),
        )
        ds["time_bounds"] = (
            ("time", "nv"),
            np.stack([t, t + np.timedelta64(30, "m")], axis=1),
        )
        for name in ["time", "time_bounds"]:
            ds[name].encoding.update(
                units="seconds since 1970-01-01", calendar="proleptic_gregorian"
            )
        ds["rain_rate"] = (
            ("time", "latitude", "longitude"),
            np.stack(frames),
            dict(
                grid_mapping="crs",
                source_variable="precipitation",
                standard_name="lwe_precipitation_rate",
                long_name="Half-hourly precipitation rate",
                units="mm h-1",
                cell_methods="time: mean",
            ),
        )
        ds["crs"] = xr.DataArray(np.int32(0), attrs=CRS.from_epsg(4326).to_cf())
        return ds


ADAPTER = Source()
