"""Offline contract tests for the shared CLI and the model contributor template."""

import hashlib
import sys
import unittest
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

if any(find_spec(dep) is None for dep in ("xarray", "zarr", "pyproj")):
    raise unittest.SkipTest("requires optional radar exchange dependencies")

import numpy as np
import xarray as xr

from adapters import zarr_model_runner as model_runner
from docs.templates.model.zarr_io import prepare_input, unpack_output
from interfaces.model import InputRequirements, OutputSpecification
from utils.model_contract import validate_input
from utils.radar_observations import write_context


class Demo:
    """Test double with no training data, backend dependencies or model weights."""

    def capabilities(self):
        return SimpleNamespace(id="demo", version="0.1", data_adapter_id="fixture")

    def weights(self):
        return SimpleNamespace(sha256=hashlib.sha256(b"fixture").hexdigest())

    def input_requirements(self):
        return InputRequirements("RR", "mm h-1", 2, 5, (2, 3), "float32", False)

    def output_specification(self):
        return OutputSpecification(
            "RR", "mm h-1", (5, 10), (2, 3), "float32", False, "input"
        )

    def validate_input(self, observations):
        validate_input(observations, self.input_requirements(), self.capabilities())

    def prepare(self, observations):
        return prepare_input(self, observations)

    def predict(self, prepared, *, weights_path):
        batch, observations = prepared
        result = np.repeat(batch[:, -1:], 2, axis=1)
        return unpack_output(self, observations, result)


class RunnerTest(unittest.TestCase):
    def setUp(self):
        from pyproj import CRS

        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name)
        self.src = folder / "observations.zarr"
        self.dst = folder / "forecast.zarr"
        self.weights = folder / "test.bin"
        self.weights.write_bytes(b"fixture")
        self.values = np.arange(18, dtype="f4").reshape(3, 2, 3)
        times = ["2024-02-29T23:45:00Z", "2024-02-29T23:50:00Z", "2024-02-29T23:55:00Z"]
        grid = dict(
            crs=CRS.from_epsg(32632).to_wkt(),
            axis_units="m",
            x=np.arange(3) + 500000,
            y=np.arange(2),
        )
        window = dict(
            context=self.values,
            context_times=times,
            init_time=times[-1],
            unit="mm/h",
            variable="RR",
            data_id="fixture",
            cadence_minutes=5,
        )
        write_context(
            window,
            grid,
            self.src,
            variable="rain_rate",
            standard_name="rainfall_rate",
            long_name="Rain rate",
        )

    def invoke(self):
        args = [
            "model_run.py",
            "--weights",
            str(self.weights),
            "--zarr",
            str(self.src),
            "rain_rate",
            str(self.dst),
        ]
        env = {"NIB_MODEL": "demo", "NIB_ADAPTER_MODULE": "fixture_adapter"}
        with (
            patch.object(sys, "argv", args),
            patch.dict("os.environ", env),
            patch.dict(
                sys.modules, {"fixture_adapter": SimpleNamespace(ADAPTER=Demo())}
            ),
        ):
            model_runner.main()

    def test_cli(self):
        self.invoke()
        with xr.open_zarr(self.dst, chunks=None, decode_timedelta=True) as ds:
            self.assertEqual(ds.model_name, "demo")
            self.assertEqual(ds.cadence_seconds, 300)
            np.testing.assert_array_equal(
                ds.rain_rate.values, np.repeat(self.values[-1:], 2, axis=0)
            )
            np.testing.assert_array_equal(
                ds.time.values,
                np.array(
                    ["2024-03-01T00:00", "2024-03-01T00:05"], dtype="datetime64[m]"
                ),
            )
        with self.assertRaises(FileExistsError):
            self.invoke()

    def test_no_run_directory_mode(self):
        with patch.object(
            sys, "argv", ["model_run", "--run", "/run", "--weights", "x"]
        ):
            with self.assertRaises(SystemExit) as error:
                model_runner.main()
        self.assertEqual(error.exception.code, 2)
        self.assertFalse(self.dst.exists())

    def test_npz_rejected(self):
        self.src = self.src.parent / "context.npz"
        np.savez(self.src, values=self.values)
        with self.assertRaisesRegex(ValueError, "Zarr v2"):
            self.invoke()
        self.assertFalse(self.dst.exists())

    def test_invalid_destination(self):
        for self.dst in (self.src.parent / "fields.npz", self.src / "forecast.zarr"):
            with self.assertRaisesRegex(ValueError, "destination"):
                self.invoke()
            self.assertFalse(self.dst.exists())

    def test_wrong_weights(self):
        self.weights.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.invoke()
        self.assertFalse(self.dst.exists())

    def test_wrong_output_shape(self):
        with self.assertRaisesRegex(ValueError, "shape"):
            unpack_output(Demo(), None, np.zeros((1, 2, 3, 2), dtype="f4"))
