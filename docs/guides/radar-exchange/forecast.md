## Forecast products and file names

The required global attribute `forecast_product` identifies the output. Read
`source_product` → `forecast_product` to identify the task. Look up
`model_description` by model name and version in the model declaration.

Each run stores `forecast.zarr`. From this directory, run
`python export_forecast.py path/to/forecast.zarr downloads` to validate and copy
a store for download. Existing destinations are protected.

```text
NiB_{source}_{model}_{product}_{init_time}_step{X}min_horizon{Y}min.zarr
NiB_DPC_IRENE_RRATE_20261119T035000Z_step5min_horizon60min.zarr
```

Use the short names in export_forecast.py. Register aliases for new identifiers
containing underscores. The UTC start is forecast_reference_time. X is
cadence_seconds in minutes. Y is the largest lead_time in minutes. The exporter
rejects fractional minutes. The example covers 03:55 through 04:50 UTC.
