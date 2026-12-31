"""Offline file-backed tests. Set NIB_SAT_ROOT to a directory with both source samples."""

import os
import unittest
from importlib import import_module
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import xarray as xr

from adapters.__main__ import adapter_for, adapter_ids, run

validate = import_module("docs.guides.radar-exchange.validate").validate


class Readers(unittest.TestCase):
    def test_preview_readers(self):
        for source in ("imerg_final", "goes19_abi", "dmi_odim_fullrange"):
            self.assertIn(source, adapter_ids(include_local=True))
            self.assertEqual(adapter_for(source).capabilities().id, source)

    @unittest.skipUnless(
        os.getenv("NIB_SAT_ROOT"), "set NIB_SAT_ROOT for the reference files"
    )
    def test_offline(self):
        for source in ("imerg", "goes"):
            with self.subTest(source=source), TemporaryDirectory() as tmp:
                config = Path("docs/guides/data-reader") / (source + ".yaml")
                out = Path(tmp) / "observations.zarr"
                run(str(config), os.environ["NIB_SAT_ROOT"], str(out))
                with xr.open_zarr(out, chunks=None) as ds:
                    self.assertEqual(validate(ds, "observations"), [])
                    if source == "imerg":
                        self.assertEqual(ds.rain_rate.shape, (6, 150, 200))
                        self.assertTrue(
                            (
                                np.diff(ds.time_bounds.values, axis=1)
                                == np.timedelta64(30, "m")
                            ).all()
                        )
                        self.assertTrue(
                            validate(ds.drop_vars("time_bounds"), "observations")
                        )
                    else:
                        self.assertEqual(ds.radiance_C02.shape, (1, 2000, 2000))
                        self.assertEqual(ds.radiance_C13.shape, (1, 500, 500))
                        self.assertEqual(ds.radiance_C15.dims, ds.radiance_C13.dims)
                        self.assertTrue(
                            validate(ds.drop_vars("time_bounds_C02"), "observations")
                        )
                        self.assertTrue(
                            validate(
                                ds.drop_vars("observation_time_C13"), "observations"
                            )
                        )

    @unittest.skipUnless(os.getenv("NIB_SAT_ROOT"), "set NIB_SAT_ROOT")
    def test_missing_imerg_chunk(self):
        import shutil

        src = Path(os.environ["NIB_SAT_ROOT"]) / "gpm_final.zarr"
        with TemporaryDirectory() as tmp:
            shutil.copytree(
                src,
                Path(tmp) / src.name,
                ignore=lambda folder, files: (
                    ["c"] if Path(folder).name == "precipitation" else []
                ),
            )
            with self.assertRaisesRegex(
                FileNotFoundError, "Missing precipitation chunk"
            ):
                run(
                    "docs/guides/data-reader/imerg.yaml",
                    tmp,
                    str(Path(tmp) / "unused.zarr"),
                )
