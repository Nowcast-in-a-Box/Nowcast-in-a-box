# NiB model container contract for radar forecasts

**Draft 0.1.0 · offline batch inference**

The model container accepts only a consolidated observation Zarr v2 directory and writes a fresh forecast Zarr v2 directory. One invocation processes one initialization. New images use `adapters/zarr_model_runner.py`. Older images outside this draft use a separate entry point.

## Wrap an existing inference pipeline

Keep the trained network, checkpoint and inference code. At the input boundary, turn
decoded observations into the tensors the contributor uses. At the output boundary,
undo the contributor's transforms, restore masks and coordinates, and write physical
values to forecast.zarr. Packaging requires no retraining. A new physical quantity,
sampling interval or domain still needs scientific validation.

Ask for a runnable model or checkpoint plus architecture and loading code, backend
versions, one input window and its reference output. Record tensor names, axis
order, history length, grid spacing, missing-data rules, normalization, units,
forecast leads and any crop or ensemble dimension. A state dictionary alone does
not specify these details.

### Configuration-only ONNX example

The [CPU adapter](../../templates/model/onnx/adapter.py) handles one self-contained
ONNX file with float32 tensors [1, time, y, x], complete input, the same projected
grid and quantity, deterministic output and regular leads. It optionally rejects
negative inputs, clips to the configured bounds, divides by scale, runs the model,
then multiplies by scale and clips the decoded result. It cannot infer these rules
from a filename. Use [backend.json](../../templates/model/onnx/backend.json) only
when it matches the contributor's original preprocessing. For other transforms
or PyTorch inference use the custom adapter below.

From the repository root, with Atlas initialized, set WEIGHT_DIR to a private
directory holding NowcastNet.onnx and provide the model-ready CMA example under
inputs. The commands below use Bash. Build once, then reuse the image with a
different read-only model configuration and checkpoint. Set NIB_MODEL to the
Atlas id. For a new model use its own declaration and SHA-256.

```sh
docker build -f docs/templates/model/onnx/Dockerfile -t nib-onnx:zarr .
mkdir model-config output-onnx
cp atlas/contracts/models/cma_radar/nowcastnet.json model-config/declaration.json
cp docs/templates/model/onnx/backend.json model-config/
docker run --rm --pull=never --network none -e NIB_MODEL=nowcastnet \
  -v "$PWD/model-config:/model:ro" -v "$WEIGHT_DIR:/weights:ro" \
  -v "$PWD/inputs:/inputs:ro" -v "$PWD/output-onnx:/out" \
  nib-onnx:zarr --weights /weights/NowcastNet.onnx \
  --zarr /inputs/observations.zarr reflectivity /out/forecast.zarr
python docs/guides/radar-exchange/validate.py forecast output-onnx/forecast.zarr
```

The original executable and a reference case remain the authority for checking
the new wrapper. Compare arrays, masks, units, timestamps and grid coordinates
outside the container. Use the same random seed for stochastic models when possible.

### Custom adapter

What the model author provides

1. Register the model through the [NiB contribution process](../model-contribution.md). The Atlas declaration under `atlas/contracts/models/<data>/<model>.json` defines the model ID, version, paired reader, history length, cadence, units, spatial shape, leads, missing-data policy and weight checksum. Keep one authoritative declaration.
2. Start from the [adapter template](../../templates/model/adapter.py). Implement `prepare` and `predict` in the adapter. Keep backend normalization, padding, batch axes and inverse transforms inside that adapter. An [input/output example](../../templates/model/zarr_io.py) shows the physical-field boundary.
3. Ship the adapter, shared runner, declaration and pinned dependencies in the image. Set `NIB_MODEL` to the declaration ID and `NIB_ADAPTER_MODULE` to the import path exporting `ADAPTER`. Make the verified weights available locally. Inference must work without network access.
4. Supply a small synthetic contract test and report a separate comparison against the same model, weights and observation window on the previous interface.

## Files crossing the container boundary

| Item | Contract | CMA NowcastNet example |
| --- | --- | --- |
| Observations | Read-only consolidated Zarr v2 directory. Use a model-ready projected grid. | `/inputs/observations.zarr` |
| Physical field | Decoded float32 array indexed by `time, y, x`. Select by array key. Match its source variable and units to Atlas. | `reflectivity` carries `source_variable=CREF` and `units=dBZ` |
| History | Read the last declared number of consecutive frames. The last observation sets the forecast reference time. | Five 128 × 128 frames at 360 s intervals. A six-frame store supplies frames 2–6. |
| Grid | One-dimensional x and y in metres, 2D latitude and longitude in degrees, scalar CRS with CF mapping and WKT. The loader orders both axes increasingly with their data. | Regional LAEA crop with 3 km spacing |
| Missing samples | NaN becomes a boolean mask. Reject missing values if the declaration disallows them. | Requires complete, nonnegative input prepared by the CMA reader |
| Weights | Supply an existing file matching the declared SHA-256. | `/opt/nib/weights/NowcastNet.onnx` |
| Forecast | Write a fresh consolidated Zarr v2 store under a writable parent. Return decoded float32 values and a mask in physical units. | `/out/forecast.zarr` with `reflectivity(time, y, x)` of shape (20, 128, 128) |

The [reader guide](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/tree/feat/data-reader/docs/guides/data-reader) distinguishes native observations from the projected model crop. File structure alone cannot establish that the model was trained for a given product.

## Build and run the CMA example

Use a local Docker builder. From the repository root, set `WEIGHT_DIR` to a directory containing only the pinned NowcastNet.onnx file. Check out the Atlas submodule first. This Dockerfile includes the checkpoint in the image. Keep that image local unless redistribution is permitted.

```sh
docker buildx build --load --build-context "weights=$WEIGHT_DIR" \
  -f adapters/cma_radar/nowcastnet/Dockerfile -t nib-nowcastnet:exchange .
```

Place the model-ready store at `inputs/observations.zarr`. These POSIX commands assume the model image is local and the output store does not exist.

```sh
mkdir -p output
docker run --rm --pull=never --network none \
  -v "$PWD/inputs:/inputs:ro" -v "$PWD/output:/out" \
  nib-nowcastnet:exchange --weights /opt/nib/weights/NowcastNet.onnx \
  --zarr /inputs/observations.zarr reflectivity /out/forecast.zarr
python docs/guides/radar-exchange/validate.py forecast output/forecast.zarr
```

Use `--zarr INPUT_STORE FIELD OUTPUT_STORE`. The input must contain `.zmetadata`. The destination must end in `.zarr` and sit outside the input store. Run directories and NPZ files are rejected. The handler must prepare the input before launch and downstream diagnostics need a Zarr reader. A successful process returns status 0. Treat any nonzero exit as failure. Check the error, retain the inputs and choose an unused output path before retrying.

## Forecast time and model identity

Store `model_name` and `model_version` from the declaration, plus `source_product`, `forecast_product`, `nib_spec_version` and `cadence_seconds`. The output cadence describes the spacing between leads. The reference time is a scalar UTC timestamp. Both valid `time` and elapsed `lead_time` use the time dimension. For every index, valid time equals reference time plus elapsed time.

| Reference UTC | Lead in Atlas | Stored duration | Valid UTC |
| --- | --- | --- | --- |
| 00:30 | 6 min | 360 s | 00:36 |
| 00:30 | 12 min | 720 s | 00:42 |
| 00:30 | 120 min | 7,200 s | 02:30 |

The current shared writer supports a single deterministic field on the input grid, unchanged physical units, and at least two regularly spaced leads. The wider format also describes ensembles with `ensemble_member, time, y, x`. The IRENE prototype uses that layout in a separate wrapper. Ensemble support in this shared writer remains open.

## Relation to MLCast

[Leif’s MLCast inference container builder](https://github.com/leifdenby/mlcast-inference-container-builder#readme) provides a batch interface and an HTTP service. We follow its batch convention for valid time, elapsed lead, reference time and the ensemble axis. The following decisions are specific to this NiB draft.

| Concern | MLCast batch example | NiB shared runner |
| --- | --- | --- |
| Variable selection | CF standard name | Explicit array key, then source ID, variable and unit checks against Atlas |
| Initialization | Selectable reference time, defaulting to the last observation | Last observation in the supplied window |
| Storage | Local or cloud stores, Zarr v2 or v3 | Local consolidated v2. Reject an existing destination. |
| Deterministic forecast | Ensemble axis in the batch layout | Omit the ensemble axis for a deterministic field |

## Acceptance checks

Run `python scripts/check-radar-exchange.py` from the repository root with the optional reader dependencies installed. The synthetic test exercises the actual CLI parser, UTC rollover, weight mismatch, output shape errors and overwrite protection. Confirm that tests ran without skips.

For a real model, compare valid timestamps, leads, coordinates, masks, units and every valid pixel with a matched baseline. Record the maximum absolute difference and count of differing pixels. Report each model version separately. A successful exchange test establishes data compatibility only. Evaluating forecast skill requires independent observations at the forecast times.
