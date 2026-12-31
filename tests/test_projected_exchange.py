"""Projected radar cases generated in a temporary directory without credentials."""

import unittest
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory

from utils.radar_observations import write_context, write_radar_bundle


@unittest.skipUnless(
    all(find_spec(name) for name in ("xarray", "zarr", "pyproj")),
    "requires radar exchange dependencies",
)
class ProjectedTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.out = self.root / "observations.zarr"

    def test_dmi_bundle(self):
        import numpy as np
        import xarray as xr
        from pyproj import CRS

        wkt = CRS.from_proj4(
            "+proj=stere +lat_0=56 +lon_0=10.5666 +units=m +datum=WGS84"
        ).to_wkt()
        frame = xr.DataArray(
            np.array([[-32.0, np.nan], [18.0, 10.0]], dtype="f4"),
            dims=("y", "x"),
            coords={
                "y": ("y", [500.0, 0.0], {"units": "m"}),
                "x": ("x", [0.0, 500.0], {"units": "m"}),
                "crs": ((), 0, {"crs_wkt": wkt}),
            },
            attrs=dict(
                units="dBZ", nodata_raw=255, undetect_raw=0, gain=0.5, offset=-32
            ),
        )
        bundle = dict(
            source="dmi_odim_fullrange",
            request=dict(interval_minutes=10),
            data={"2025-01-01T00:00:00Z": {"dbz": frame}},
        )
        write_radar_bundle(bundle, self.out, {})
        with xr.open_zarr(self.out, chunks=None) as ds:
            self.assertEqual(ds.dbz.undetect_value, -32.0)
            self.assertEqual(ds.dbz.source_fill_value, 255)
            self.assertEqual(ds.cadence_seconds, 600)
            np.testing.assert_array_equal(ds.dbz[0], frame)
            np.testing.assert_array_equal(ds.y, frame.y)
            self.assertEqual(ds.crs.grid_mapping_name, "stereographic")

    def test_cma_context_excludes_truth(self):
        import numpy as np
        import xarray as xr

        from adapters.cma_radar.source import _regional_grid
        from interfaces.model import InputRequirements
        from utils.zarr_fields import ZarrFields

        grid = _regional_grid(118.0, 32.0)
        times = [f"2025-01-01T00:{6 * i:02d}:00Z" for i in range(6)]
        window = dict(
            context_times=times,
            init_time=times[-1],
            context=np.ones((6, 128, 128), dtype="f4"),
            target=np.full((20, 128, 128), 42, dtype="f4"),
            variable="CREF",
            unit="dBZ",
            data_id="cma_radar",
            cadence_minutes=6,
        )
        write_context(
            window,
            grid,
            self.out,
            variable="reflectivity",
            standard_name="equivalent_reflectivity_factor",
            long_name="Composite reflectivity",
        )
        with xr.open_zarr(self.out, chunks=None) as ds:
            self.assertEqual(ds.time.size, 6)
            np.testing.assert_array_equal(ds.reflectivity, window["context"])
        data = ZarrFields(self.out, "reflectivity").observations(
            InputRequirements("CREF", "dBZ", 5, 6, (128, 128), "float32", False)
        )
        self.assertEqual(data.times, tuple(times[1:]))
        np.testing.assert_array_equal(data.values, window["context"][1:])

    @unittest.skipUnless(find_spec("rasterio"), "requires rasterio")
    def test_dpc_geotiff(self):
        import numpy as np
        import rasterio
        import xarray as xr

        from adapters.dpc_sri_geotiff.ingest import create, utc

        for minute in range(0, 30, 5):
            path = self.root / f"dpc_sri.2025010100{minute:02d}.tif"
            with rasterio.open(
                path,
                "w",
                driver="GTiff",
                height=1400,
                width=1200,
                count=1,
                dtype="float32",
                nodata=-9999,
                compress="deflate",
                crs="+proj=tmerc +lat_0=42 +lon_0=12.5 +datum=WGS84 +units=m",
                transform=rasterio.transform.from_origin(-600000, 650000, 1000, 1000),
            ) as dst:
                a = np.full((1400, 1200), minute, dtype="f4")
                a[394, 400] = -9999.0
                dst.write(a, 1)
        folder = create(
            self.root,
            self.root,
            "dpc",
            utc("2025-01-01T00:00:00Z"),
            "test",
            export_zarr=True,
        )
        with xr.open_zarr(folder / "inputs/observations.zarr", chunks=None) as ds:
            self.assertEqual(ds.rain_rate.shape, (6, 256, 256))
            self.assertEqual(ds.rain_rate.units, "mm h-1")
            self.assertTrue(np.isnan(ds.rain_rate.values[:, -1, 0]).all())
            np.testing.assert_array_equal(
                ds.rain_rate.values[:, 0, 0], np.arange(0, 30, 5)
            )
            with np.load(folder / "inputs/context.npz") as a:
                np.testing.assert_array_equal(ds.rain_rate.values, a["values"])
                np.testing.assert_array_equal(np.isnan(ds.rain_rate.values), a["mask"])
