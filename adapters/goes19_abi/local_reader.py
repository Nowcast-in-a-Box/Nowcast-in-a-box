"""GOES-19 ABI M1 radiances, native grids and per-band acquisition times."""

from pathlib import Path

from interfaces.data import (
    ChannelSpec,
    DataCapabilities,
    SpatialSpec,
    VariableSpec,
    loader_config,
)
from utils.satellite_exchange import Satellite, times

BANDS = {"C02": "500m", "C13": "2km", "C15": "2km"}


class Source(Satellite):
    CAPABILITIES = DataCapabilities(
        "goes19_abi",
        "0.1.0",
        "GOES-19 ABI L1b RadM1",
        "ABI",
        ChannelSpec(
            "closed",
            tuple(
                VariableSpec(
                    k,
                    "radiance",
                    "W m-2 sr-1 um-1" if k == "C02" else "mW m-2 sr-1 (cm-1)-1",
                )
                for k in BANDS
            ),
        ),
        SpatialSpec(crop=False),
        1,
        ("netcdf",),
    )

    def inspect_sample(self, root):
        return {"sample": next(root.glob("OR_ABI-L1b-RadM1-*_G19_*.nc")).name}

    def read(self, r):
        import h5py
        import numpy as np
        import xarray as xr
        from pyproj import CRS, Transformer

        if tuple(r.bbox) != (-180, -90, 180, 90):
            raise ValueError("M1 exports the whole sector. Use [-180,-90,180,90].")

        def scalar(a):
            v = np.asarray(a).item()
            return v.decode() if isinstance(v, bytes) else v

        def decode(v):
            return v[:].astype("f8") * scalar(v.attrs["scale_factor"]) + scalar(
                v.attrs["add_offset"]
            )

        def date(v, clock):
            if (
                scalar(v.attrs.get("units", clock.attrs["units"]))
                != "seconds since 2000-01-01 12:00:00"
            ):
                raise ValueError("Unexpected ABI time origin")
            return np.datetime64("2000-01-01T12:00:00", "us") + np.rint(
                v[()] * 1e6
            ).astype("timedelta64[us]")

        root = Path(loader_config(r)["data_dir"])
        requested = times(r)
        ds = xr.Dataset(
            attrs=dict(
                source_product="GOES-19 ABI L1b RadM1",
                cadence_seconds=60,
                nib_spec_version="0.1.0-draft",
                time_convention="UTC scan start rounded to source filename precision",
            )
        )
        ds.coords["time"] = (
            "time",
            np.array(
                [a.replace(tzinfo=None) for a in requested], dtype="datetime64[ns]"
            ),
            dict(standard_name="time", axis="T"),
        )
        for ch in r.channels:
            tag = BANDS[ch]
            y, x = "y_" + tag, "x_" + tag
            values = []
            bounds = []
            mid = []
            previous = None
            names = []
            for a in requested:
                key = a.strftime("%Y%j%H%M%S") + str(a.microsecond // 100000)
                paths = list(root.glob(f"OR_ABI-L1b-RadM1-M6{ch}_G19_s{key}_*.nc"))
                if len(paths) != 1:
                    raise ValueError(
                        f"Expected one M1 {ch} file at {a}, found {len(paths)}"
                    )
                names.append(paths[0].name)
                with h5py.File(paths[0]) as d:
                    if int(d["band_id"][0]) != int(ch[1:]) or np.datetime64(
                        scalar(d.attrs["time_coverage_start"]).rstrip("Z"), "ns"
                    ) != np.datetime64(a.replace(tzinfo=None), "ns"):
                        raise ValueError("Band or scan start mismatch")
                    cr = {
                        k: scalar(v)
                        for k, v in d["goes_imager_projection"].attrs.items()
                    }
                    proj = CRS.from_cf(cr)
                    if "crs" in ds and not proj.equals(CRS.from_wkt(ds.crs.crs_wkt)):
                        raise ValueError("Projection changed")
                    ds["crs"] = xr.DataArray(
                        np.int32(0),
                        attrs=dict(
                            cr, crs_wkt=proj.to_wkt(), spatial_ref=proj.to_wkt()
                        ),
                    )
                    new = x not in ds
                    for axis, name in [("x", x), ("y", y)]:
                        coord = decode(d[axis]) * cr["perspective_point_height"]
                        if not new and not np.array_equal(ds[name], coord):
                            raise ValueError("Native grid changed")
                        ds.coords[name] = (
                            name,
                            coord,
                            dict(
                                units="m",
                                standard_name="projection_" + axis + "_coordinate",
                            ),
                        )
                    if new:
                        lon, lat = Transformer.from_crs(
                            proj, 4326, always_xy=True
                        ).transform(*np.meshgrid(ds[x], ds[y]))
                        for name, arr, unit in [
                            ("latitude", lat, "degrees_north"),
                            ("longitude", lon, "degrees_east"),
                        ]:
                            if not np.isfinite(arr).all():
                                raise ValueError("Off-earth cells are unsupported")
                            ds.coords[name + "_" + tag] = (
                                (y, x),
                                arr,
                                dict(units=unit, standard_name=name),
                            )
                    v = d["Rad"]
                    fill = scalar(v.attrs["_FillValue"])
                    values.append(
                        np.where(v[:] == fill, np.nan, decode(v)).astype("f4")
                    )
                    b = date(d["time_bounds"], d["t"])
                    t = date(d["t"], d["t"])
                    if not b[0] <= t <= b[1] or abs(
                        b[0] - np.datetime64(a.replace(tzinfo=None))
                    ) >= np.timedelta64(100, "ms"):
                        raise ValueError("Inconsistent scan bounds")
                    bounds.append(b)
                    mid.append(t)
                    attrs = dict(
                        units=scalar(v.attrs["units"]),
                        standard_name=scalar(v.attrs["standard_name"]),
                        channel_id=ch,
                        wavelength_um=float(d["band_wavelength"][0]),
                        source_variable="Rad",
                        long_name="ABI " + ch + " radiance",
                        grid_mapping="crs",
                        source_fill_value=fill,
                        cell_methods=scalar(v.attrs["cell_methods"]).replace(
                            "t: ", "time: ", 1
                        ),
                    )
                    if previous is not None and attrs != previous:
                        raise ValueError("Band metadata changed")
                    previous = attrs
            clock = "observation_time_" + ch
            ds.coords[clock] = (
                "time",
                np.array(mid, dtype="datetime64[ns]"),
                dict(bounds="time_bounds_" + ch),
            )
            ds["time_bounds_" + ch] = (
                ("time", "nv"),
                np.array(bounds, dtype="datetime64[ns]"),
            )
            for k in [clock, "time_bounds_" + ch]:
                ds[k].encoding.update(units="microseconds since 2000-01-01 12:00:00")
            ds["radiance_" + ch] = (
                ("time", y, x),
                np.stack(values),
                dict(attrs, source_files=names, observation_time=clock),
            )
        return ds


ADAPTER = Source()
