"""Exercise a dimension mapping in memory, without changing the original stores."""

import sys
from pathlib import Path

import numpy as np
import xarray as xr


def check(path):
    with xr.open_zarr(path, chunks=None, decode_timedelta=True) as src:
        src.load()
        np.testing.assert_array_equal(
            src.time, src.forecast_reference_time + src.lead_time
        )
        if not np.all(np.diff(src.time.values) > np.timedelta64(0, "s")):
            raise ValueError("Valid times must be unique and increasing")
        ensemble = "member" in src.dims
        mapped = src.swap_dims({"lead_time": "time"})
        if ensemble:
            mapped = mapped.rename({"member": "ensemble_member"})
        fields = [v for v in mapped.data_vars if "time" in mapped[v].dims]
        if not fields:
            raise ValueError("Missing forecast fields")
        expected = (("ensemble_member",) if ensemble else ()) + ("time", "y", "x")
        for v in fields:
            if mapped[v].dims != expected:
                raise ValueError(mapped[v].dims)
        restored = mapped.swap_dims({"time": "lead_time"})
        if ensemble:
            restored = restored.rename({"ensemble_member": "member"})
        xr.testing.assert_identical(src, restored)
        print(path, fields, expected, "roundtrip PASS")


if __name__ == "__main__":
    for store in sys.argv[1:]:
        check(Path(store))
