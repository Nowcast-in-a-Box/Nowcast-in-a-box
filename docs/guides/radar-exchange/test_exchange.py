import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import xarray as xr
from export_forecast import download_name
from migrate_forecast import convert, normalize
from model_io import forecast
from synthetic import sample
from validate import validate


class ExchangeTest(unittest.TestCase):
    def test_forecast_product_and_download(self):
        fc = forecast(sample("dpc"), "rain_rate", 3)
        fc.attrs.update(source_product="dpc_sri_geotiff", model_name="irene")
        self.assertEqual(fc.forecast_product, "precipitation_rate")
        name = download_name(fc.isel(time=slice(1, None)))
        self.assertTrue(name.startswith("NiB_DPC_IRENE_RRATE_"))
        self.assertTrue(name.endswith("Z_step5min_horizon15min.zarr"))
        del fc.attrs["forecast_product"]
        self.assertTrue(validate(fc, "forecast"))
        self.assertEqual(normalize(fc).forecast_product, "precipitation_rate")
        self.assertNotIn("forecast_product", fc.attrs)
        fc.attrs["forecast_product"] = " "
        with self.assertRaises(ValueError):
            download_name(fc)

    def test_grid_and_values(self):
        ds = sample("dmi")
        ds.x.attrs["units"] = "km"
        ds.longitude.attrs["units"] = "degrees_north"
        y = ds.y.values.copy()
        y[2] = y[1]
        ds.coords["y"] = ("y", y, ds.y.attrs)
        ds.dbz.attrs["undetect_value"] = np.nan
        ds.dbz.values[0, 0, 0] = np.inf
        ds.crs.attrs["grid_mapping_name"] = "latitude_longitude"
        errors = validate(ds, "observations")
        for name in (
            "x.units",
            "longitude.units",
            "y",
            "dbz.undetect_value",
            "dbz",
            "crs.grid_mapping_name",
        ):
            self.assertTrue(any(e.startswith(name + ":") for e in errors), errors)

    def test_intervals(self):
        ds = sample("dpc")
        ds.rain_rate.attrs["cell_methods"] = "time: mean"
        self.assertTrue(validate(ds, "observations"))
        ds.time.attrs["bounds"] = "time_bounds"
        starts = ds.time.values
        ds["time_bounds"] = (
            ("time", "nv"),
            np.column_stack((starts, starts + np.timedelta64(300, "s"))),
        )
        self.assertEqual(validate(ds, "observations"), [])
        ds.time_bounds.values[0, 1] = starts[0]
        self.assertTrue(
            any(e.startswith("time_bounds:") for e in validate(ds, "observations"))
        )
        del ds.rain_rate.attrs["cell_methods"]
        self.assertTrue(
            any(".cell_methods:" in e for e in validate(ds, "observations"))
        )

    def test_reject_forecast_as_history(self):
        fc = forecast(sample("cma"), "reflectivity", 2)
        self.assertTrue(validate(fc, "observations"))
        fc.attrs["nib_spec_version"] = "other"
        self.assertTrue(validate(fc, "forecast"))

    def test_migrate(self):
        fc = forecast(sample("dpc"), "rain_rate", 3)
        fc["rain_rate"] = fc.rain_rate.expand_dims(ensemble_member=[0, 1])
        legacy = fc.rename({"ensemble_member": "member"}).swap_dims(
            {"time": "lead_time"}
        )
        legacy.attrs["model_id"] = legacy.attrs.pop("model_name")
        del legacy.attrs["cadence_seconds"]
        with TemporaryDirectory() as folder:
            src = Path(folder) / "old.zarr"
            dst = Path(folder) / "new.zarr"
            legacy.to_zarr(src, mode="w-", zarr_format=2, consolidated=True)
            convert(src, dst)
            with xr.open_zarr(dst, chunks=None, decode_timedelta=True) as ds:
                xr.testing.assert_identical(fc, ds.load())
            with self.assertRaises(FileExistsError):
                convert(src, dst)
        self.assertIn("model_id", legacy.attrs)
        legacy.attrs["model_name"] = "different"
        with self.assertRaisesRegex(ValueError, "disagree"):
            normalize(legacy)

    def test_profiles(self):
        for key, field in [
            ("dmi", "dbz"),
            ("cma", "reflectivity"),
            ("dpc", "rain_rate"),
        ]:
            ds = sample(key)
            self.assertEqual(validate(ds, "observations"), [])
            fc = forecast(ds, field, 2)
            self.assertEqual(validate(fc, "forecast"), [])
            np.testing.assert_array_equal(ds[field][-1], fc[field][0])
            fc.coords["time"] = fc.time + np.timedelta64(1, "s")
            self.assertTrue(
                any("reference_time +" in e for e in validate(fc, "forecast"))
            )

    def test_bad_metadata(self):
        ds = sample("dmi")
        del ds.dbz.attrs["units"]
        ds.dbz.attrs["grid_mapping"] = "unknown"
        errors = validate(ds, "observations")
        self.assertEqual(
            [e.split(":")[0] for e in errors], ["dbz.units", "dbz.grid_mapping"]
        )

    def test_members(self):
        fc = forecast(sample("dpc"), "rain_rate", 2)
        fc["rain_rate"] = fc.rain_rate.expand_dims(ensemble_member=[1, 2])
        self.assertEqual(validate(fc, "forecast"), [])
        fc.coords["ensemble_member"] = [1, 1]
        self.assertTrue(any("unique" in e for e in validate(fc, "forecast")))


if __name__ == "__main__":
    unittest.main()
