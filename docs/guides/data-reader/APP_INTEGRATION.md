# NiB App integration for radar Zarr exchange

The first end-to-end case is CMA CREF → NowcastNet. The reader accepts six historical scans without requiring future verification frames. The model container writes the forecast directly. The App still needs to schedule the two steps and surface validation errors.

## Which code to use

| Component | GitHub branch | Entry point |
| --- | --- | --- |
| Reader and validation | [feat/data-reader](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/tree/feat/data-reader/docs/guides/data-reader) | `python -m adapters.cma_radar.export_context`, [other readers](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/blob/feat/data-reader/docs/guides/data-reader/README.md) |
| Forecast images | [feat/radar-zarr-exchange](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/tree/feat/radar-zarr-exchange) | [CMA build](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/blob/feat/radar-zarr-exchange/docs/guides/radar-exchange/model-container.md), [DMI and DPC builds](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/tree/feat/radar-zarr-exchange/scripts/forecast_containers) |
| Exchange contract | [Radar draft 0.1.0](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/blob/feat/radar-zarr-exchange/docs/guides/radar-exchange/specs/0.1.0-draft/radar.md) | `docs/guides/radar-exchange/validate.py` and `export_forecast.py` |

Use separate checkouts with their pinned Atlas submodules. Build the model image from the forecast branch first. Run the commands below from the reader checkout. The exchange boundary is a directory on disk. Do not import Python adapters into the Go handler. Pass paths as separate arguments through the existing job runner.

## CMA smoke test

Use Python 3.12 with the reader dependencies in `docs/guides/radar-exchange/requirements.txt`. Use a fresh directory per job. These POSIX commands assume six local CREF binaries at 10:00, 10:06, 10:12, 10:18, 10:24 and 10:30 UTC and a locally built image. Replace the data path and first scan time together.

```sh
set -eu
job="$(mktemp -d)"
mkdir "$job/output"
tools=docs/guides/radar-exchange
python -m adapters.cma_radar.export_context --data ./data/cma \
  --start 2024-07-05T10:00:00Z --center-lon 118 --center-lat 32 \
  --output "$job/observations.zarr"
python "$tools/validate.py" observations "$job/observations.zarr"
docker run --rm --pull=never --network none \
  -v "$job/observations.zarr:/obs:ro" -v "$job/output:/out" \
  nib-nowcastnet:exchange --weights /opt/nib/weights/NowcastNet.onnx \
  --zarr /obs reflectivity /out/forecast.zarr
python "$tools/validate.py" forecast "$job/output/forecast.zarr"
python "$tools/export_forecast.py" "$job/output/forecast.zarr" "$job/downloads"
```

The regional reader produces a 128 × 128 projected grid with 3 km spacing. The adapter uses the last five of six frames. The native geographic CMA export is a separate product. Keep the existing retrospective workflow for verification. The checkpoint was trained on SEVIR, so this check establishes compatibility only.

## What the App should read

1. Stop on a nonzero exit. Keep the input and logs for diagnosis. Use a fresh output path on retry. Treat the store as ready only after the model exits successfully and validation passes.
2. Open consolidated Zarr v2 with decoded UTC times and durations. Read `source_product`, `forecast_product`, `model_name`, `model_version`, `nib_spec_version` and `cadence_seconds` from root attributes. Use the variable's units, grid mapping and actual output coordinates.
3. Use scalar `forecast_reference_time` as initialization. For each frame, `time = forecast_reference_time + lead_time(time)`. Lead times are stored in seconds. If present, expose `ensemble_member` separately from the time slider.
4. Display the task using `source_product → forecast_product`. The optional text `model_description` belongs to the versioned model declaration. Older declarations may omit it. Automatic metadata transfer from model JSON is still under discussion.

| Tested route | Input variable and history | Output product | Output shape and interval |
| --- | --- | --- | --- |
| CMA CREF → NowcastNet | reflectivity, 6 × 6 min | composite_reflectivity | 20 × 128 × 128, every 6 min |
| DMI fullRange → pySTEPS LK | dbz, last 3 × 10 min, finite pixels | radar_reflectivity | 12 × y × x, every 10 min |
| DPC SRI → IRENE | rain_rate, 6 × 5 min, configured region | precipitation_rate | 4 members × 12 × 256 × 256, every 5 min |

DMI and DPC use local base images. IRENE also needs the read-only model artifacts. Both entry points accept either northing order and write increasing northing. Use the [reader commands](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/blob/feat/data-reader/docs/guides/radar-exchange/reader-integration.md) and the default IRENE crop. ArcoDataHub VMI, IMERG and GOES-19 have reader support only in this handoff. Satellite products use separate profiles.

## Download naming

Keep `forecast.zarr` inside each run. Use the exporter to create a separate copy for download. The result is a directory. Transport packaging is an App decision.

```text
NiB_{source}_{model}_{product}_{init_time}_step{X}min_horizon{Y}min.zarr
NiB_CMA_NowcastNet_CREF_20240705T103000Z_step6min_horizon120min.zarr
```

X is the output interval in minutes. Y is the maximum lead in minutes. In this case the first valid time is 10:36 UTC and the last is 12:30 UTC. Register new short identifiers in the exporter. Never overwrite an existing download. The current filename omits the model version, so keep different runs in separate directories.

## Release boundaries

This is a development handoff. No new desktop release, public image, model weights or raw files are included. Review product licensing, attribution and Atlas registration before distribution. Check the model, product, expected dimensions and timestamps in addition to structural validation. Existing forecasts without `forecast_product` can be migrated on the forecast branch using `python docs/guides/radar-exchange/migrate_forecast.py OLD.zarr NEW.zarr`. Inspect the product assignment before publishing.
