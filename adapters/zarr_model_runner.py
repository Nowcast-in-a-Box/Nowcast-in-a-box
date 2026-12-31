"""Run one offline model with a required observation Zarr and forecast Zarr."""

import argparse
import hashlib
import importlib
import os
from pathlib import Path

from utils.zarr_fields import ZarrFields


def run(source, variable, target, model_id, module, weights_path):
    source, target = Path(source), Path(target)
    if not source.is_dir() or not (source / ".zmetadata").is_file():
        raise ValueError("expected a consolidated Zarr v2 observation directory")
    if target.exists():
        raise FileExistsError(target)
    if target.suffix != ".zarr" or target.resolve().is_relative_to(source.resolve()):
        raise ValueError("choose a new .zarr destination outside the observation store")
    if not model_id or not module:
        raise ValueError("model image must declare NIB_MODEL and NIB_ADAPTER_MODULE")
    adapter = importlib.import_module(module).ADAPTER
    if model_id != adapter.capabilities().id:
        raise ValueError("model image identity disagrees with declaration")
    weights = Path(weights_path)
    with weights.open("rb") as stream:
        if (
            hashlib.file_digest(stream, "sha256").hexdigest()
            != adapter.weights().sha256
        ):
            raise ValueError("offline weight checksum mismatch")
    access = ZarrFields(source, variable)
    observations = access.observations(adapter.input_requirements())
    adapter.validate_input(observations)
    prepared = adapter.prepare(observations)
    forecast = adapter.predict(prepared, weights_path=str(weights))
    access.write_forecast(target, forecast, observations, adapter)
    return forecast


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    parser.add_argument(
        "--zarr",
        required=True,
        nargs=3,
        metavar=("OBSERVATIONS", "VARIABLE", "FORECAST"),
    )
    parser.add_argument("--weights", required=True)
    args = parser.parse_args()
    run(
        *args.zarr,
        os.environ.get("NIB_MODEL"),
        os.environ.get("NIB_ADAPTER_MODULE"),
        args.weights,
    )
    print(os.environ["NIB_MODEL"], args.zarr[2])


if __name__ == "__main__":
    main()
