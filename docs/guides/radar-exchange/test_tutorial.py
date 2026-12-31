"""Exercise the standalone exchange scripts without parsing documentation."""

import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import xarray as xr


def run():
    here = Path(__file__).resolve().parent
    commands = [
        ["synthetic.py", "tutorial"],
        ["validate.py", "observations", "tutorial/dmi/observations.zarr"],
        [
            "model_io.py",
            "--input-zarr",
            "tutorial/dmi/observations.zarr",
            "--field",
            "dbz",
            "--forecast-steps",
            "2",
            "--output-zarr",
            "tutorial/dmi/forecast.zarr",
        ],
        ["validate.py", "forecast", "tutorial/dmi/forecast.zarr"],
        ["packed_demo.py", "--generate", "radar.h5", "packed.zarr"],
        ["validate.py", "observations", "packed.zarr"],
    ]
    with tempfile.TemporaryDirectory() as folder:
        for script, *args in commands:
            subprocess.run(
                [sys.executable, str(here / script), *args], cwd=folder, check=True
            )
        with xr.open_zarr(Path(folder) / "packed.zarr", chunks=None) as ds:
            np.testing.assert_array_equal(ds.dbz.values[:, 0, 0], np.full(6, np.nan))
            np.testing.assert_array_equal(ds.dbz.values[:, 1, 1], np.full(6, -32))
            np.testing.assert_array_equal(ds.dbz.values[:, 1, 2], np.full(6, 18))
        with xr.open_zarr(
            Path(folder) / "tutorial/dmi/forecast.zarr",
            chunks=None,
            decode_timedelta=True,
        ) as fc:
            np.testing.assert_array_equal(
                fc.time.values,
                np.array(
                    ["2025-01-01T01:00", "2025-01-01T01:10"], dtype="datetime64[ns]"
                ),
            )
    print("PASS", len(commands), "standalone commands and independent reference checks")


if __name__ == "__main__":
    run()
