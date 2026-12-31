"""Exercise the optional model storage path without model weights or remote data."""

import unittest
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

if any(find_spec(dep) is None for dep in ("xarray", "zarr", "pyproj", "yaml")):
    raise unittest.SkipTest("requires optional radar exchange dependencies")

import numpy as np
import xarray as xr

from interfaces.fields import Forecast
from interfaces.model import InputRequirements, OutputSpecification
from utils.forecast_products import forecast_product
from utils.model_contract import validate_input
from utils.zarr_fields import ZarrFields


class Example:
    def capabilities(self):
        return SimpleNamespace(id="demo", version="0.1", data_adapter_id="example")

    def output_specification(self):
        return OutputSpecification(
            "RR", "mm h-1", (5, 10), (2, 3), "float32", True, "input"
        )


class ModelStoreTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.src = Path(folder.name) / "observations.zarr"
        self.dst = Path(folder.name) / "forecast.zarr"
        self.req = InputRequirements("RR", "mm h-1", 2, 5, (2, 3), "float32", True)
        self.ds = xr.Dataset(
            attrs=dict(
                nib_spec_version="0.1.0-draft",
                source_product="example",
                cadence_seconds=300,
            )
        )
        self.ds.coords["time"] = np.array(
            ["2024-01-01T00:00", "2024-01-01T00:05", "2024-01-01T00:10"],
            dtype="datetime64[ns]",
        )
        self.ds.coords["x"] = ("x", [0, 1000, 2000], {"units": "m"})
        self.ds.coords["y"] = ("y", [1000, 0], {"units": "m"})
        from pyproj import CRS, Transformer

        crs = CRS.from_proj4("+proj=tmerc +lat_0=42 +lon_0=12.5 +datum=WGS84 +units=m")
        self.ds["crs"] = ((), np.int32(0), crs.to_cf())
        lon, lat = Transformer.from_crs(crs, 4326, always_xy=True).transform(
            *np.meshgrid(self.ds.x, self.ds.y)
        )
        for name, grid in [("latitude", lat), ("longitude", lon)]:
            self.ds.coords[name] = (("y", "x"), grid)
        data = np.arange(18, dtype="f4").reshape(3, 2, 3)
        data[-1, 0, 1] = np.nan
        self.ds["rain_rate"] = (
            ("time", "y", "x"),
            data,
            dict(
                units="mm h-1",
                grid_mapping="crs",
                source_variable="RR",
                standard_name="rainfall_rate",
                long_name="Rain rate",
            ),
        )

    def read(self):
        self.ds.to_zarr(self.src, mode="w-", consolidated=True, zarr_format=2)
        store = ZarrFields(self.src, "rain_rate")
        return store, store.observations(self.req)

    def test_radar_products(self):
        for variable, expected in (
            ("dbz", "radar_reflectivity"),
            ("rain_rate", "precipitation_rate"),
            ("CREF", "composite_reflectivity"),
            ("VMI", "vertical_maximum_intensity"),
        ):
            with self.subTest(variable=variable):
                self.assertEqual(forecast_product(variable), expected)
        with self.assertRaises(ValueError):
            forecast_product(" ")

    def test_round_trip(self):
        store, obs = self.read()
        validate_input(obs, self.req, Example().capabilities())
        np.testing.assert_array_equal(obs.values, self.ds.rain_rate.values[1:, ::-1])
        np.testing.assert_array_equal(obs.mask, np.isnan(obs.values))
        fc = Forecast(
            "RR",
            "mm h-1",
            obs.values,
            ("2024-01-01T00:15:00Z", "2024-01-01T00:20:00Z"),
            obs.grid,
            obs.mask,
            obs.times[-1],
            (5, 10),
        )
        store.write_forecast(self.dst, fc, obs, Example())
        with xr.open_zarr(self.dst, chunks=None, decode_timedelta=True) as d:
            np.testing.assert_array_equal(d.rain_rate, obs.values)
            np.testing.assert_array_equal(d.latitude, self.ds.latitude.values[::-1])
            np.testing.assert_array_equal(d.longitude, self.ds.longitude.values[::-1])
            np.testing.assert_array_equal(
                d.time, d.forecast_reference_time + d.lead_time
            )
            self.assertEqual(d.lead_time.dims, ("time",))
            self.assertEqual(d.forecast_product, "precipitation_rate")
            self.assertNotIn("model_description", d.attrs)
        with self.assertRaises(FileExistsError):
            store.write_forecast(self.dst, fc, obs, Example())

    def test_bad_cadence(self):
        self.ds.attrs["cadence_seconds"] = 600
        with self.assertRaisesRegex(ValueError, "cadence"):
            self.read()

    def test_bad_reference(self):
        self.ds.rain_rate.attrs["grid_mapping"] = "absent"
        with self.assertRaisesRegex(ValueError, "CRS"):
            self.read()
