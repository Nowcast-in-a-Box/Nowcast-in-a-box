"""ArcoDataHub VMI to NiB, through the public CLI request path."""

import unittest
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory

if any(find_spec(dep) is None for dep in ("xarray", "zarr", "pyproj", "yaml")):
    raise unittest.SkipTest("requires optional radar exchange dependencies")

import numpy as np
import xarray as xr
import yaml
from pyproj import CRS

from adapters.__main__ import run
from interfaces.errors import ConstraintError


class ArcoExchangeTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.output = self.root / "observations.zarr"
        self.path = self.root / "request.yaml"
        self.request = dict(
            source="mlcast_opera_plus_it_vmi",
            data_dir="vmi.zarr",
            initial_time="2026-12-10T08:15:00Z",
            history_steps=2,
            interval_minutes=5,
            channels=["vmi"],
            region=dict(bbox=[9.99, 51.99, 10.01, 52.01]),
        )
        self.path.write_text(yaml.safe_dump(self.request))
        self.ds = xr.Dataset(
            {
                "vmi": (
                    ("time", "y", "x"),
                    np.pad(
                        np.tile(
                            np.array(
                                [[-9999, -9998, -1], [0, 2, np.nan], [1, 2, 3]],
                                dtype="f4",
                            ),
                            (2, 1, 1),
                        ),
                        ((0, 0), (2, 2), (1, 1)),
                    ),
                    dict(units="dBZ", grid_mapping="crs"),
                ),
                "crs": ((), 0, dict(crs_wkt=CRS.from_epsg(3035).to_wkt())),
            },
            coords={
                "x": ("x", 4321000 + np.arange(-2, 3) * 500, dict(units="m")),
                "y": ("y", 3210000 + np.arange(3, -4, -1) * 500, dict(units="m")),
                "time": np.array(
                    ["2026-12-10T08:10", "2026-12-10T08:15"], dtype="datetime64[ns]"
                ),
            },
            attrs=dict(fill_value=-9999, no_echo_value=-9998),
        )

    def export(self):
        self.ds.to_zarr(self.root / "vmi.zarr", consolidated=True, zarr_format=2)
        return run(str(self.path), str(self.root), str(self.output))

    def test_roundtrip(self):
        bundle = self.export()
        first = next(iter(bundle["data"].values()))["vmi"]
        self.assertFalse(first.valid_mask.values[1, 0])
        self.assertTrue(first.no_echo_mask.values[1, 1])
        self.assertTrue((self.output / ".zmetadata").exists())
        with xr.open_zarr(self.output, chunks=None) as ds:
            self.assertEqual(ds.vmi.dims, ("time", "y", "x"))
            self.assertEqual(ds.cadence_seconds, 300)
            self.assertEqual(ds.vmi.source_fill_value, -9999)
            self.assertEqual(ds.vmi.undetect_value, -9998)
            self.assertEqual(ds.vmi.units, "dBZ")
            self.assertEqual(ds.crs.grid_mapping_name, "lambert_azimuthal_equal_area")
            np.testing.assert_array_equal(ds.time, self.ds.time)
            np.testing.assert_array_equal(
                ds.vmi.values[0, 1:4], [[np.nan, -9998, -1], [0, 2, np.nan], [1, 2, 3]]
            )
        with self.assertRaises(FileExistsError):
            run(str(self.path), str(self.root), str(self.output))

    def test_unexpected_code(self):
        self.ds.attrs["no_echo_value"] = -9999
        with self.assertRaisesRegex(ConstraintError, "no-echo"):
            self.export()
        self.assertFalse(self.output.exists())

    def test_missing_time(self):
        self.ds = self.ds.isel(time=slice(1, None))
        with self.assertRaisesRegex(FileNotFoundError, "historical frames"):
            self.export()
