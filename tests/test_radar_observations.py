"""Exercise the existing adapter CLI with a synthetic CMA archive."""

import unittest
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory

if any(find_spec(dep) is None for dep in ("xarray", "zarr", "pyproj", "yaml")):
    raise unittest.SkipTest("requires optional radar exchange dependencies")

import numpy as np
import xarray as xr
import yaml

from adapters.__main__ import run
from utils.radar_observations import write_observations


class RadarReaderTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.output = self.root / "observations.zarr"

    def test_cma(self):
        for minute in ("00", "06"):
            t = f"2025-01-01T00:{minute}:00Z"
            np.savez(
                self.root / f"{minute}.npz",
                reflectivity=np.array(
                    [[-128.0, -100.0, -2.0], [0.0, 2.0, 3.0], [6.0, 7.0, 9.0]],
                    dtype="f4",
                ),
                data_time=t,
                generation_time=t,
                latitude=[31.0, 31.01, 31.02],
                longitude=[117.0, 117.01, 117.02],
                bbox=[117.0, 31.0, 117.02, 31.02],
                resolution_deg=0.01,
                source="cma_radar",
                source_file="demo.bin",
                unit="dBZ",
                product="CREF",
            )
        config = dict(
            source="cma_radar",
            data_dir=str(self.root),
            channels=["CREF"],
            initial_time=t,
            history_steps=2,
            interval_minutes=6,
            region=dict(bbox=[117.0, 31.0, 117.02, 31.02]),
            output=dict(
                zarr=dict(
                    profile="radar-exchange",
                    path=str(self.output),
                    geographic_crs="EPSG:4326",
                )
            ),
        )
        path = self.root / "request.yaml"
        path.write_text(yaml.safe_dump(config))
        run(str(path), None)
        with xr.open_zarr(self.output, chunks=None) as ds:
            self.assertEqual(ds.reflectivity.dims, ("time", "latitude", "longitude"))
            self.assertEqual(ds.cadence_seconds, 360)
            self.assertEqual(ds.reflectivity.undetect_value, -128)
            self.assertEqual(ds.crs.grid_mapping_name, "latitude_longitude")
            np.testing.assert_array_equal(
                ds.reflectivity.values[0, 0], [-128.0, np.nan, -2.0]
            )
            self.assertEqual(ds.time.size, 2)

    def test_misaligned(self):
        a = xr.DataArray(
            np.ones((2, 2)),
            dims=("latitude", "longitude"),
            coords={"latitude": [1, 2], "longitude": [3, 4]},
            attrs={"units": "dBZ"},
        )
        with self.assertRaisesRegex(ValueError, "changed grid"):
            write_observations(
                {
                    "2025-01-01T00:00:00Z": a,
                    "2025-01-01T00:06:00Z": a.assign_coords(latitude=[1, 3]),
                },
                self.output,
                product="test",
                variable="dbz",
                units="dBZ",
                source_variable="DBZH",
                cadence_seconds=360,
                standard_name="equivalent_reflectivity_factor",
                long_name="Reflectivity",
                geographic_crs="EPSG:4326",
            )
        self.assertFalse(self.output.exists())
