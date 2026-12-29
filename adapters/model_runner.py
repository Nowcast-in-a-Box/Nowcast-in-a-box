"""Run one declared model against one stored observation bundle, offline."""

import argparse
import importlib
import json
import os
from pathlib import Path

from utils.model_contract import validate_forecast
from utils.stored_fields import StoredFields, add_forecast, save_manifest, sha256


def run(directory, model_id, module, weights_path, *, zarr_io=None):
    """Choose either a legacy run directory or a standalone Zarr exchange."""
    if (directory is None) == (zarr_io is None):
        raise ValueError("choose one storage mode")
    manifest = None
    if directory is not None:
        root = Path(directory)
        manifest = json.loads((root / "manifest.json").read_text())
    stage = "declaration"
    try:
        if not model_id or not module:
            raise ValueError(
                "model image must declare NIB_MODEL and NIB_ADAPTER_MODULE"
            )
        adapter = importlib.import_module(module).ADAPTER
        capabilities = adapter.capabilities()
        if model_id != capabilities.id:
            raise ValueError("model image identity disagrees with declaration")
        requirements = adapter.input_requirements()
        output = adapter.output_specification()
        spec = adapter.weights()
        stage = "weights"
        weights = Path(weights_path)
        if not weights.is_file() or sha256(weights) != spec.sha256:
            raise ValueError(
                "offline weight checksum mismatch; prepare pinned weights first"
            )
        stage = "input"
        if zarr_io is None:
            access = StoredFields(root)
        else:
            from utils.zarr_fields import ZarrFields

            source, variable, target = zarr_io
            if Path(target).exists():
                raise FileExistsError(target)
            access = ZarrFields(source, variable)
        observations = access.observations(requirements)
        adapter.validate_input(observations)
        stage = "prepare"
        prepared = adapter.prepare(observations)
        stage = "predict"
        forecast = adapter.predict(prepared, weights_path=str(weights))
        stage = "output"
        validate_forecast(forecast, output, observations)
        stage = "store"
        if zarr_io is None:
            add_forecast(root, model_id, capabilities.version, spec.sha256, forecast)
        else:
            access.write_forecast(target, forecast, observations, adapter)
    except Exception as exc:
        if manifest is not None:
            manifest.update(status="failed", error=str(exc), failure_stage=stage)
            save_manifest(root, manifest)
        raise
    return forecast


def main():
    parser = argparse.ArgumentParser()
    storage = parser.add_mutually_exclusive_group(required=True)
    storage.add_argument("--run")
    storage.add_argument(
        "--zarr", nargs=3, metavar=("OBSERVATIONS", "VARIABLE", "FORECAST")
    )
    parser.add_argument("--weights", required=True)
    args = parser.parse_args()
    model_id = os.environ.get("NIB_MODEL")
    run(
        args.run,
        model_id,
        os.environ.get("NIB_ADAPTER_MODULE"),
        args.weights,
        zarr_io=args.zarr,
    )
    print(model_id)


if __name__ == "__main__":
    main()
