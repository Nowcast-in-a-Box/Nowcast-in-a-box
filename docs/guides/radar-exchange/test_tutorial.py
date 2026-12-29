"""Execute the README shell examples in a fresh directory."""

import re
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import xarray as xr


def run():
    here = Path(__file__).resolve().parent
    blocks = re.findall(
        r"```sh\n(.*?)```", (here / "README.md").read_text(encoding="utf-8"), re.S
    )
    count = 0
    with tempfile.TemporaryDirectory() as folder:
        for block in blocks:
            for line in block.strip().splitlines():
                cmd, script, *args = shlex.split(line)
                if cmd != "python" or script not in {
                    "model_io.py",
                    "packed_demo.py",
                    "synthetic.py",
                    "validate.py",
                }:
                    raise ValueError(line)
                subprocess.run(
                    [sys.executable, str(here / script), *args], cwd=folder, check=True
                )
                count += 1
        if count < 5:
            raise RuntimeError("Missing tutorial steps")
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
    print("PASS", count, "tutorial commands and independent reference checks")


if __name__ == "__main__":
    run()
