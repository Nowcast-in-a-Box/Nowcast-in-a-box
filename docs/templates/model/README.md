# Model contribution template

Set the top-level `model_description` to one sentence describing the input, prediction task and output grid. The forecast store references this declaration by model name and version.

Copy `adapter.py`, `Dockerfile`, `requirements.txt`, and this README into
`adapters/<data-id>/<model-id>/`. Move the template `declaration.json` to
`atlas/contracts/models/<data-id>/<model-id>.json`; that file is the single declaration
authority. Do not keep a second declaration in the adapter directory. Replace
the example IDs and Dockerfile paths, then implement `prepare` and `predict`.
Both methods raise `NotImplementedError` until implemented. The template has no
working backend or fabricated forecast.

`DeclaredModelAdapter.declaration_path` points to that contract file. Its
inherited `capabilities()`, `weights()`, `input_requirements()`, and
`output_specification()` queries read it without loading a backend.
`validate_input(observations)` enforces the declared physical input contract.
Existing `atlas/contracts/models/sevir/*.json` files are concrete schema examples.
Register the pair in the catalog separately.

The public boundary is:

```python
Observations(source, variable_id, units, values, times, grid, mask)
Forecast(variable_id, units, values, times, grid, mask, init_time, lead_minutes)

adapter.validate_input(observations)
prepared = adapter.prepare(observations)
forecast = adapter.predict(prepared, weights_path="/weights/model.bin")
```

Values are physical `float32` arrays shaped `(time, y, x)`, without a batch axis.
Times must be explicit UTC. Supply a grid with `crs`, increasing `x` and `y`
coordinates, and `axis_units`, plus a boolean mask matching the values (`True`
means missing). Forecast valid times equal initialization plus the declared
positive lead minutes. `prepare` may return any backend-private representation,
including tensors, normalized values, or batches. `predict` must undo those
conversions before returning a `Forecast` and preserve its physical metadata.
Use `utils.model_contract.validate_forecast` to check the result.

Choose your own backend and pin its dependencies in `requirements.txt`. The
example includes the shared NumPy and Zarr dependencies. Declare a real
weight filename and SHA256, and use an immutable upstream revision when providing
a download URL. Never fetch weights during inference. A missing weight or hash
mismatch must fail offline; verify it in `predict` too for direct adapter callers.
The template's null weight metadata deliberately cannot pass release validation.

## Zarr-only container

Build from the repository root with the Atlas submodule checked out.
Set NIB_MODEL and NIB_ADAPTER_MODULE in the image. Mount the consolidated
Zarr v2 input and the weights read-only. Mount a separate writable output
directory. Use the array key from the store as the middle argument.

```sh
python -m adapters.zarr_model_runner --weights /weights/model.bin --zarr /inputs/observations.zarr rain_rate /out/forecast.zarr
```

Use a fresh forecast destination for each initialization. No manifest or run
directory is required. See [the container guide](../../guides/radar-exchange/model-container.md)
for a working CMA example and [zarr_io.py](zarr_io.py) for a tensor adapter.
Run `python scripts/check-radar-exchange.py` from the repository root.
Keep real data and restricted checkpoints outside public build contexts.
The existing manifest-based release and diagnostics tooling requires separate
migration before it can consume this interface.
