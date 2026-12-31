"""Optional NiB observation export for decoded radar frames from data adapters."""

from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

from utils.model_contract import utc


def write_observations(
    frames,
    path,
    *,
    product,
    cadence_seconds,
    variable,
    source_variable,
    standard_name,
    long_name,
    units,
    geographic_crs=None,
    undetect_value=None,
    source_fill_value=None,
    license_text=None,
):
    """Write UTC-keyed two-dimensional DataArrays on one native grid.

    The caller decodes packed values and maps missing data to NaN. No resampling.
    Geographic inputs require a provider-specified CRS. Projected inputs carry WKT.
    """
    import xarray as xr
    from pyproj import CRS, Transformer

    target = Path(path)
    if target.exists():
        raise FileExistsError(target)
    if type(cadence_seconds) is not int or cadence_seconds <= 0:
        raise ValueError("supply a positive integer cadence in seconds")
    if not frames or not all(
        (product, variable, source_variable, standard_name, long_name, units)
    ):
        raise ValueError("supply radar frames and their physical metadata")
    keys = sorted(frames, key=utc)
    times = np.array(
        [utc(k).replace(tzinfo=None) for k in keys], dtype="datetime64[ns]"
    )
    gaps = np.diff(times)
    if np.any(gaps <= np.timedelta64(0, "s")) or np.any(
        gaps % np.timedelta64(cadence_seconds, "s") != np.timedelta64(0, "s")
    ):
        raise ValueError("duplicate times or off-cadence frames")
    first = frames[keys[0]]
    dims = first.dims
    projected = dims == ("y", "x")
    if projected:
        if geographic_crs is not None:
            raise ValueError("projected frames must supply their own CRS")
        crs = CRS.from_wkt(first.coords["crs"].attrs["crs_wkt"])
        if not crs.is_projected:
            raise ValueError("expected a projected CRS")
    elif dims == ("latitude", "longitude") and geographic_crs:
        crs = CRS.from_user_input(geographic_crs)
        if not crs.is_geographic:
            raise ValueError("expected a geographic CRS")
    else:
        raise ValueError(
            "supply projected y/x or latitude/longitude with geographic_crs"
        )
    mapping = crs.to_cf()
    if not mapping.get("grid_mapping_name"):
        raise ValueError("no CF grid mapping for this CRS")
    mapping["spatial_ref"] = mapping["crs_wkt"]
    coords = {"time": ("time", times, dict(standard_name="time", axis="T"))}
    for name in dims:
        axis = first.coords[name]
        delta = np.diff(axis.values.astype(float))
        if (
            axis.dims != (name,)
            or not axis.size
            or not np.isfinite(axis.values).all()
            or not (np.all(delta > 0) or np.all(delta < 0))
        ):
            raise ValueError(f"invalid axis {name}")
        if projected:
            coords[name] = (
                name,
                axis.values,
                dict(units="m", standard_name=f"projection_{name}_coordinate"),
            )
    if projected:
        lon, lat = Transformer.from_crs(
            crs, crs.geodetic_crs, always_xy=True
        ).transform(*np.meshgrid(first.x.values, first.y.values))
    else:
        lat, lon = first.latitude.values, first.longitude.values
    for name, data, unit in [
        ("latitude", lat, "degrees_north"),
        ("longitude", lon, "degrees_east"),
    ]:
        if not np.isfinite(data).all() or np.any(
            np.abs(data) > (90 if name == "latitude" else 360)
        ):
            raise ValueError(f"invalid {name}")
        coords[name] = (
            dims if projected else (name,),
            data,
            dict(standard_name=name, units=unit),
        )
    values = []
    for key in keys:
        a = frames[key]
        if a.dims != dims or any(
            not np.array_equal(a.coords[k], first.coords[k]) for k in dims
        ):
            raise ValueError(f"changed grid at {key}")
        if projected and (
            any(a[k].attrs.get("units") != "m" for k in dims)
            or CRS.from_wkt(a.coords["crs"].attrs["crs_wkt"]) != crs
        ):
            raise ValueError(f"changed CRS or non-metric axes at {key}")
        if a.attrs.get("units") != units or np.isinf(a.values).any():
            raise ValueError(f"check units or invalid values at {key}")
        if a.dtype.kind != "f":
            raise ValueError("supply decoded floating point frames")
        values.append(a.values)
    attrs = dict(
        nib_spec_version="0.1.0-draft",
        source_product=product,
        cadence_seconds=cadence_seconds,
    )
    if license_text:
        attrs["license"] = license_text
    meta = dict(
        units=units,
        standard_name=standard_name,
        long_name=long_name,
        grid_mapping="crs",
        source_variable=source_variable,
    )
    if source_fill_value is not None:
        meta["source_fill_value"] = float(source_fill_value)
    if undetect_value is not None:
        meta["undetect_value"] = float(undetect_value)
    ds = xr.Dataset(
        {
            variable: (("time", *dims), np.stack(values), meta),
            "crs": ((), np.int32(0), mapping),
        },
        coords=coords,
        attrs=attrs,
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=target.parent) as directory:
        tmp = Path(directory) / "observations.zarr"
        ds.to_zarr(
            tmp,
            mode="w-",
            zarr_format=2,
            consolidated=True,
            encoding={variable: {"chunks": (1, *first.shape)}},
        )
        tmp.rename(target)
    return target


def write_context(window, grid, path, *, variable, standard_name, long_name):
    """Write the projected context from a runtime window. Never include targets."""
    import xarray as xr

    if grid.get("axis_units") != "m":
        raise ValueError("context grid must use metres")
    times = window["context_times"]
    if (
        not times
        or any(utc(a) >= utc(b) for a, b in zip(times, times[1:]))
        or utc(times[-1]) != utc(window["init_time"])
    ):
        raise ValueError("invalid context times")
    unit = "mm h-1" if window["unit"] == "mm/h" else window["unit"]
    coords = {
        "x": ("x", grid["x"], {"units": "m"}),
        "y": ("y", grid["y"], {"units": "m"}),
        "crs": ((), np.int32(0), {"crs_wkt": grid["crs"]}),
    }
    frames = {
        stamp: xr.DataArray(
            frame, dims=("y", "x"), coords=coords, attrs={"units": unit}
        )
        for stamp, frame in zip(times, window["context"], strict=True)
    }
    return write_observations(
        frames,
        path,
        product=window["data_id"],
        variable=variable,
        source_variable=window["variable"],
        units=unit,
        standard_name=standard_name,
        long_name=long_name,
        cadence_seconds=60 * window["cadence_minutes"],
    )


def write_radar_bundle(bundle, path, options):
    """Translate reader-specific encodings at the DataBundle boundary."""
    source = bundle["source"]
    kwargs = dict(
        product=source,
        cadence_seconds=bundle["request"]["interval_minutes"] * 60,
        license_text=options.get("license"),
        geographic_crs=options.get("geographic_crs"),
    )
    if source == "mlcast_opera_plus_it_vmi":
        metadata = bundle["metadata"]
        frames = {t: fields["vmi"] for t, fields in bundle["data"].items()}
        return write_observations(
            frames,
            path,
            variable="vmi",
            source_variable="vmi",
            standard_name="equivalent_reflectivity_factor",
            long_name="Vertical Maximum Intensity",
            units="dBZ",
            source_fill_value=metadata["source_fill_value"],
            undetect_value=metadata["no_echo_value"],
            **kwargs,
        )
    if source == "cma_radar":
        raw = {t: fields["CREF"] for t, fields in bundle["data"].items()}
        # Follow the existing CREF decoder after scaling. Preserve negative echoes.
        frames = {t: a.where((a > -100) | (a == -128)) for t, a in raw.items()}
        kwargs.update(
            variable="reflectivity", source_variable="CREF", undetect_value=-128.0
        )
    elif source == "dmi_odim_fullrange":
        if kwargs["cadence_seconds"] != 600:
            raise ValueError("DMI fullRange requires 600 seconds between nominal scans")
        frames = {t: fields["dbz"] for t, fields in bundle["data"].items()}
        codes = {
            (
                a.attrs["nodata_raw"],
                a.attrs["undetect_raw"] * a.attrs["gain"] + a.attrs["offset"],
            )
            for a in frames.values()
        }
        if len(codes) != 1:
            raise ValueError("inconsistent DMI decoding rules")
        missing, undetect = codes.pop()
        kwargs.update(
            variable="dbz",
            source_variable="DBZH",
            source_fill_value=missing,
            undetect_value=undetect,
        )
    else:
        raise ValueError(f"no radar bundle mapping for {source}")
    return write_observations(
        frames,
        path,
        standard_name="equivalent_reflectivity_factor",
        long_name="Radar reflectivity",
        units="dBZ",
        **kwargs,
    )
