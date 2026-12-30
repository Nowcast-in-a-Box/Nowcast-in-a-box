"""Attach DPC truth and reconcile equivalent GDAL WKT encodings for NiB."""
from pathlib import Path

import numpy as np
from rasterio.crs import CRS

from adapters.dpc_sri_geotiff.attach_target import main
from utils.stored_fields import StoredFields, save_manifest

root = Path("/run")
access = StoredFields(root)
if "target" not in access.manifest["observations"]:
    main()
    access = StoredFields(root)

target = access.manifest["observations"]["target"]
forecast = access.manifest["forecasts"]["irene"]
observed = access.cube(target)
predicted = access.cube(forecast)
src = target["grid"]["crs"]
dst = forecast["grid"]["crs"]
if CRS.from_wkt(src) != CRS.from_wkt(dst) or any(
    not np.array_equal(observed[k], predicted[k]) for k in ("x", "y")
):
    raise ValueError("The DPC observation grid does not match IRENE.")
if src != dst:
    target["grid"]["crs"] = dst
    save_manifest(root, access.manifest)
