"""NiB draft radar and satellite exchange checks. Run against an already decoded store."""

import argparse
import re
from pathlib import Path

import numpy as np
import xarray as xr
from pyproj import CRS
from pyproj.exceptions import CRSError


def validate_abi(ds):
    errors = []
    bands = [k for k in ds.data_vars if k.startswith("radiance_")]
    if (
        "time" not in ds.coords
        or ds.time.dtype.kind != "M"
        or not bands
        or ds.attrs.get("cadence_seconds") != 60
        or "crs" not in ds
        or ds.crs.attrs.get("grid_mapping_name") != "geostationary"
    ):
        return ["ABI: require radiance, geostationary CRS and 60 s M1 cadence"]
    for name in bands:
        a = ds[name]
        ch = name.removeprefix("radiance_")
        tag = {"C02": "500m", "C13": "2km", "C15": "2km"}.get(ch)
        clock = "observation_time_" + ch
        bounds = "time_bounds_" + ch
        rename = {k + "_" + str(tag): k for k in ("x", "y", "latitude", "longitude")}
        if (
            not tag
            or not all(k in ds.coords for k in rename)
            or a.attrs.get("channel_id") != ch
            or a.attrs.get("observation_time") != clock
            or not 0 < float(a.attrs.get("wavelength_um", 0)) < 100
            or a.attrs.get("cell_methods") != "time: point area: point"
        ):
            errors.append(
                name + ": check native grid, channel, wavelength and time metadata"
            )
            continue
        if (
            clock not in ds.coords
            or ds[clock].attrs.get("bounds") != bounds
            or bounds not in ds
            or ds[bounds].dims != ("time", "nv")
            or ds[bounds].shape[1] != 2
            or ds[clock].dims != ("time",)
            or ds[clock].dtype.kind != "M"
            or ds[bounds].dtype.kind != "M"
        ):
            errors.append(name + ": missing scan timing")
            continue
        start, end = ds[bounds].values.T
        if not np.all(
            (start <= ds[clock].values)
            & (ds[clock].values <= end)
            & (start < end)
            & (abs(start - ds.time.values) < np.timedelta64(100, "ms"))
        ):
            errors.append(name + ": inconsistent scan timing")
        view = (
            ds[["crs", name]].assign_coords({k: ds[k] for k in rename}).rename(rename)
        )
        errors.extend(validate(view, "observations", _single_grid=True))
    return errors


def validate(ds, stage, *, _single_grid=False):
    if (
        not _single_grid
        and stage == "observations"
        and ds.attrs.get("source_product") == "GOES-19 ABI L1b RadM1"
    ):
        return validate_abi(ds)
    if stage not in ("observations", "forecast"):
        raise ValueError("Choose observations or forecast")
    errors = []

    def check(ok, key, fix):
        if not ok:
            errors.append(f"{key}: {fix}")
        return ok

    fc = stage == "forecast"
    check(
        ds.attrs.get("nib_spec_version") == "0.1.0-draft",
        "nib_spec_version",
        "use 0.1.0-draft or a validator for your version",
    )
    if not fc:
        for name in (
            "forecast_reference_time",
            "lead_time",
            "ensemble_member",
            "member",
        ):
            check(
                name not in ds and name not in ds.dims,
                name,
                "forecast metadata cannot be used in an observations store",
            )
    attrs = ["nib_spec_version", "source_product"]
    if fc:
        attrs.extend(["forecast_product", "model_name", "model_version"])
    for attr in attrs:
        val = ds.attrs.get(attr)
        check(isinstance(val, str) and val.strip(), attr, "supply a nonempty string")
    step = ds.attrs.get("cadence_seconds")
    regular = check(
        isinstance(step, (int, np.integer)) and not isinstance(step, bool) and step > 0,
        "cadence_seconds",
        "set a positive integer in seconds",
    )
    if not check(
        "time" in ds.coords
        and ds.time.dims == ("time",)
        and ds.time.size > 0
        and ds.time.dtype.kind == "M",
        "time",
        "supply a nonempty UTC datetime axis",
    ):
        return errors
    times = ds.time.values
    check(
        not np.isnat(times).any() and np.all(np.diff(times) > np.timedelta64(0, "s")),
        "time",
        "remove missing or duplicate dates and sort ascending",
    )
    if regular:
        delta = np.timedelta64(int(step), "s")
        gaps = np.diff(times)
        check(
            np.all(gaps == delta)
            if fc
            else np.all(gaps % delta == np.timedelta64(0, "s")),
            "time",
            "align times to cadence_seconds",
        )
    if ds.attrs.get("source_product") == "GPM IMERG Final half-hourly":
        check(
            step == 1800
            and "rain_rate" in ds
            and ds.rain_rate.attrs.get("cell_methods") == "time: mean"
            and ds.rain_rate.attrs.get("units") == "mm h-1",
            "rain_rate",
            "expected 1800 s mean rate in mm h-1",
        )
        check(
            "time_bounds" in ds
            and ds.time_bounds.shape == (len(times), 2)
            and ds.time_bounds.dtype.kind == "M"
            and np.array_equal(ds.time_bounds.values[:, 0], times)
            and np.array_equal(
                ds.time_bounds.values[:, 1], times + np.timedelta64(30, "m")
            ),
            "time_bounds",
            "expected IMERG intervals starting at time and ending 30 min later",
        )
    has_bounds = "time_bounds" in ds
    bounds = ds.time.attrs.get("bounds")
    if has_bounds or bounds is not None:
        check(
            bounds == "time_bounds" and has_bounds,
            "time.bounds",
            "link the time coordinate to an existing time_bounds array",
        )
    if has_bounds:
        b = ds.time_bounds
        if check(
            b.dims == ("time", "nv")
            and b.shape == (len(times), 2)
            and b.dtype.kind == "M",
            "time_bounds",
            "provide two datetimes per row with dimensions (time, nv)",
        ):
            starts, ends = b.values.T
            check(
                np.all(starts < ends) and np.all((starts <= times) & (times <= ends)),
                "time_bounds",
                "supply ordered, nonempty intervals bracketing each timestamp",
            )
    if fc:
        if check(
            "forecast_reference_time" in ds.coords
            and ds.forecast_reference_time.ndim == 0
            and ds.forecast_reference_time.dtype.kind == "M",
            "forecast_reference_time",
            "supply one UTC datetime",
        ) and check(
            "lead_time" in ds.coords
            and ds.lead_time.dims == ("time",)
            and ds.lead_time.dtype.kind == "m",
            "lead_time",
            "use durations indexed by time",
        ):
            check(
                np.all(ds.lead_time.values > np.timedelta64(0, "s")),
                "lead_time",
                "use positive forecast durations",
            )
            check(
                np.array_equal(
                    times, ds.forecast_reference_time.values + ds.lead_time.values
                ),
                "time",
                "set valid time to forecast_reference_time + lead_time",
            )
    ensemble = fc and "ensemble_member" in ds.dims
    if ensemble:
        key = "ensemble_member"
        check(
            key in ds.coords
            and ds[key].dims == (key,)
            and ds[key].dtype.kind in "iu"
            and ds[key].size > 0
            and len(np.unique(ds[key])) == ds[key].size,
            key,
            "provide unique integer identifiers",
        )
    xy = "x" in ds.dims or "y" in ds.dims
    spatial = ("y", "x") if xy else ("latitude", "longitude")
    if check("crs" in ds and ds.crs.ndim == 0, "crs", "supply a scalar CRS variable"):
        attrs = ds.crs.attrs
        try:
            crs = CRS.from_wkt(attrs.get("crs_wkt") or attrs.get("spatial_ref") or "")
            check(
                crs.is_projected if xy else crs.is_geographic,
                "crs",
                "match the CRS to the coordinate layout",
            )
            check(
                bool(attrs.get("grid_mapping_name"))
                and crs.to_cf().get("grid_mapping_name")
                == attrs.get("grid_mapping_name"),
                "crs.grid_mapping_name",
                "match the CF mapping name to the WKT definition",
            )
        except (ValueError, TypeError, CRSError):
            check(False, "crs.crs_wkt", "supply valid WKT in crs_wkt or spatial_ref")
    for name in spatial:
        if check(
            name in ds.coords and ds[name].dims == (name,) and ds[name].size > 0,
            name,
            "supply a 1D axis of cell centres",
        ):
            axis = ds[name].values
            check(
                axis.dtype.kind in "fiu"
                and np.isfinite(axis).all()
                and (np.all(axis[1:] > axis[:-1]) or np.all(axis[1:] < axis[:-1])),
                name,
                "supply strictly monotonic finite coordinates",
            )
            if xy:
                check(
                    ds[name].attrs.get("units") == "m",
                    name + ".units",
                    "use metres (m)",
                )
    for name, limit in (("latitude", 90), ("longitude", 360)):
        if check(
            name in ds.coords and ds[name].dims == (spatial if xy else (name,)),
            name,
            "use 2D projected or 1D geographic coordinates",
        ):
            a = ds[name].values
            expected = "degrees_north" if name == "latitude" else "degrees_east"
            check(
                ds[name].attrs.get("units") == expected,
                name + ".units",
                f"use {expected}",
            )
            check(
                a.dtype.kind in "fiu"
                and np.all(np.isfinite(a))
                and np.all((a >= max(-limit, -180)) & (a <= limit)),
                name,
                "check degree values",
            )
    layout = (("ensemble_member",) if ensemble else ()) + ("time",) + spatial
    fields = [
        k for k in ds.data_vars if k not in ("crs", "time_bounds", "missing_times")
    ]
    check(fields, "variables", "supply at least one physical field")
    for name in fields:
        a = ds[name]
        check(a.dims == layout, name, f"expected {layout}, found {a.dims}")
        check(a.dtype.kind == "f", name, "supply decoded floating point data")
        if a.dtype.kind == "f":
            check(
                not any(
                    np.isinf(a.isel(time=i).values).any() for i in range(len(times))
                )
                if "time" in a.dims
                else not np.isinf(a.values).any(),
                name,
                "replace infinite values with NaN for missing pixels",
            )
        if "undetect_value" in a.attrs:
            v = a.attrs["undetect_value"]
            check(
                isinstance(v, (int, float, np.number))
                and not isinstance(v, bool)
                and np.isfinite(v),
                name + ".undetect_value",
                "use a finite decoded no-echo sentinel distinct from NaN",
            )
        methods = str(a.attrs.get("cell_methods", ""))
        method = re.search(r"(?:^|\s)time\s*:\s*(\w+)", methods)
        if has_bounds:
            check(
                method is not None,
                name + ".cell_methods",
                "state the time statistic, e.g. time: mean",
            )
        if method and method.group(1) != "point":
            check(
                has_bounds,
                name + ".cell_methods",
                "supply time_bounds for interval statistics",
            )
        for k in ("units", "standard_name", "long_name"):
            val = a.attrs.get(k)
            check(
                isinstance(val, str) and val.strip(),
                f"{name}.{k}",
                "supply a nonempty string",
            )
        ref = a.attrs.get("grid_mapping")
        check(
            ref == "crs"
            and "crs" in ds
            and bool(ds.crs.attrs.get("grid_mapping_name")),
            name + ".grid_mapping",
            "reference crs and specify its grid_mapping_name",
        )
    return errors


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("stage", choices=["observations", "forecast"])
    p.add_argument("store")
    args = p.parse_args()
    if not (Path(args.store) / ".zmetadata").is_file():
        p.exit(
            1, "store: provide a local consolidated Zarr v2 directory with .zmetadata\n"
        )
    try:
        with xr.open_zarr(
            args.store, chunks=None, decode_timedelta=True, consolidated=True
        ) as ds:
            errors = validate(ds, args.stage)
    except (OSError, KeyError, ValueError, TypeError, OverflowError) as exc:
        p.exit(1, f"store: cannot decode dataset ({exc})\n")
    print("\n".join(errors) or "PASS (draft structural checks)")
    raise SystemExit(int(bool(errors)))
