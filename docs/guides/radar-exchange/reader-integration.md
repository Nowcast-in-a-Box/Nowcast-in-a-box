# Export observations with the existing NiB readers

Run these commands from the NiB repository root in a Python environment with the relevant reader dependencies, xarray, Zarr, numcodecs and pyproj. Use a new destination for each export. The optional exchange writer targets consolidated Zarr v2.

| Route | Data in the store | What to check |
| --- | --- | --- |
| CMA radar via `python -m adapters` | Original 1D latitude and longitude axes, CREF in dBZ | Confirm the source datum and special codes with the provider. |
| CMA regional runtime window | Model-ready projected reflectivity in dBZ | This is a separate regridded product. Only context frames enter the store. |
| DPC SRI via the ingest command | The selected model crop, in mm h⁻¹ | Compare the rows, columns and masks against `inputs/context.npz`. |
| DMI fullRange via a compatible local DataBundle | Decoded DBZH in dBZ on its projected grid | Use the local fullRange reader. Do not mix scan types. |

## CMA native geographic grid

Add the following section to an existing working CMA YAML request. The CRS here is an example for a product whose provider has confirmed WGS 84. Replace it if needed. The reader rejects a missing CRS.

```yaml
output:
  zarr:
    profile: radar-exchange
    path: runs/example-cma/observations.zarr
    geographic_crs: EPSG:4326
```

```sh
python -m adapters --config cma.yaml --data-root ./data
python docs/guides/radar-exchange/validate.py observations runs/example-cma/observations.zarr
```

The sample mapping follows the current CMA demo convention after decoding. It keeps −128 dBZ as the no-echo sentinel and maps other values at or below −100 to NaN. It preserves other negative values. Confirm this convention before using another product. Omitting the profile keeps the original CMA export behavior.

## CMA forecasting with six scans

For a live job, use six CREF binaries at six-minute intervals. Specify the first UTC scan. The last scan is the forecast reference time. The regional export does not require future observations.

```sh
python -m adapters.cma_radar.export_context --data ./data/cma --start 2024-07-05T10:00:00Z --output runs/cma/observations.zarr
python docs/guides/radar-exchange/validate.py observations runs/cma/observations.zarr
```

See [App integration](../data-reader/APP_INTEGRATION.md) for the model command, grid, and validation checks.

## CMA retrospective model grid

Use an existing runtime adapter window for a model requiring projected inputs. The geographic store above cannot be passed directly to this model. The CMA demo reader selects a 3 km regional grid, replaces no echo with zero and clips negative reflectivity for the model. Use a sample with sufficient history and future frames for the reader's retrospective window.

```python
from pathlib import Path
from adapters.__main__ import adapter_for
from utils.radar_observations import write_context

def export_cma(data_dir, event_id, start, destination):
    window, grid = adapter_for("cma_radar").read_window(
        Path(data_dir), event_id, start, center_lon=118.0, center_lat=32.0
    )
    return write_context(
        window, grid, destination, variable="reflectivity",
        standard_name="equivalent_reflectivity_factor",
        long_name="CMA composite reflectivity on the regional model grid",
    )
```

The model selects the most recent frames required by its declaration. The writer excludes future targets. The exported grid must cover the requested model domain.

## DPC SRI crop

Add `--export-zarr` to an existing DPC ingest command. For example, with six files named `dpc_sri.YYYYMMDDHHMM.tif` at five-minute intervals starting at 03:25 UTC, use the following command in a POSIX shell with the Atlas submodule checked out.

```sh
mkdir -p runs
python -m adapters.dpc_sri_geotiff.ingest --data ./data/dpc \
  --start 2026-11-19T03:25:00Z --runs runs --id example-dpc \
  --atlas-revision "$(git -C atlas rev-parse HEAD)" --export-zarr
python docs/guides/radar-exchange/validate.py observations runs/example-dpc/inputs/observations.zarr
```

The original GeoTIFFs and NPZ output remain available. The default crop is 256 × 256, ordered by increasing northing. The writer uses the units spelling `mm h-1` for the reader's `mm/h`. No rainfall values are rescaled.

## DMI fullRange

Put consecutive DMI composite fullRange HDF5 files in `dmi_odim_fullrange/raw` under the data root. Keep Doppler scans separate. Adjust the UTC end time and bounding box in [dmi.yaml](../data-reader/dmi.yaml) to match your files. Each output must be new.

```sh
python -m adapters --config docs/guides/data-reader/dmi.yaml --data-root ./data
python docs/guides/radar-exchange/validate.py observations runs/dmi/observations.zarr
```

The reader uses 10-minute slots. Raw 255 is missing and raw 0 is undetected in the sample. The writer uses the ODIM metadata for decoding.
