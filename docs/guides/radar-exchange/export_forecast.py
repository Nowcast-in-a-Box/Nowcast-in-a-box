"""Copy a validated NiB store to its public download name."""

import argparse
import re
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import xarray as xr
from validate import validate

SOURCES = {
    "dpc_sri_geotiff": "DPC",
    "dmi_odim_fullrange": "DMI",
    "cma_radar": "CMA",
    "mlcast_opera_plus_it_vmi": "ARCO",
}
MODELS = {
    "persistence_demo": "Persistence",
    "pysteps_lk_dmi_fullrange": "pySTEPS",
    "pysteps_lk": "pySTEPS",
    "pysteps": "pySTEPS",
    "irene": "IRENE",
    "nowcastnet": "NowcastNet",
}
PRODUCTS = {
    "precipitation_rate": "RRATE",
    "radar_reflectivity": "DBZ",
    "composite_reflectivity": "CREF",
    "vertical_maximum_intensity": "VMI",
}


def token(value, aliases):
    value = aliases.get(value, value)
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]*", value):
        raise ValueError(f"Register a filename alias for {value!r}")
    return value


def download_name(ds):
    issues = validate(ds, "forecast")
    if issues:
        raise ValueError("\n".join(issues))
    source = token(ds.attrs["source_product"], SOURCES)
    model = token(ds.attrs["model_name"], MODELS)
    product = token(ds.attrs["forecast_product"], PRODUCTS)
    ref = ds.forecast_reference_time.values[()]
    if ref != ref.astype("datetime64[s]"):
        raise ValueError("init_time requires whole seconds")
    init = np.datetime_as_string(ref, unit="s").replace("-", "").replace(":", "")
    cadence = int(ds.attrs["cadence_seconds"])
    last = ds.lead_time.values.max()
    minute = np.timedelta64(1, "m")
    if cadence % 60 or last % minute != np.timedelta64(0, "s"):
        raise ValueError("step and horizon require whole minutes")
    return (
        f"NiB_{source}_{model}_{product}_{init}Z_"
        f"step{cadence // 60}min_horizon{last // minute}min.zarr"
    )


def export(source, directory):
    source = Path(source).resolve(strict=True)
    directory = Path(directory).resolve()
    if directory == source or source in directory.parents:
        raise ValueError("export outside the original store")
    with xr.open_zarr(source, chunks=None, decode_timedelta=True) as ds:
        destination = directory / download_name(ds)
    if destination.exists():
        raise FileExistsError(destination)
    directory.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=directory) as staging:
        copy = Path(staging) / "forecast.zarr"
        shutil.copytree(source, copy)
        copy.rename(destination)
    return destination


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    print(export(args.source, args.directory))
