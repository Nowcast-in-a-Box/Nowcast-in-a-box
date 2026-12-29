# Radar observation and forecast exchange, 0.1.0-draft

Status: development profile for local interchange. The [quick start](../../README.md) generates examples. This proposal does not change an Atlas model declaration or the deployed handler protocol.

## Common storage

Use one consolidated Zarr v2 dataset per product, grid and run. The Zarr Python package version is independent of the storage version. Use decoded floating-point physical values with NaN for missing observations. Identify the product and scan type in source_product. Specify nib_spec_version and the nominal frame interval cadence_seconds as a positive integer in seconds. Supply licence and attribution before publication. Do not assume permission to redistribute the source.

| Rule | Provider action | Example |
|---|---|---|
| G1 | Keep the native geographic axes or projected grid. Use increasing or decreasing axes of cell centres. | CMA uses 1D latitude and longitude in degrees. DMI and DPC use 1D y and x in metres and 2D latitude and longitude in degrees. |
| G2 | Supply a scalar crs variable with CF mapping parameters and the full CRS definition. Set each field's grid_mapping to crs. | latitude_longitude, stereographic or transverse_mercator |
| V1 | Set standard_name, long_name and units on each physical variable. Confirm the quantity with the product provider. | dbz in dBZ or rain_rate in mm h-1 |
| V2 | Preserve source_variable where possible. Document source_fill_value when known and undetect_value when unique after decoding. | DMI raw 255 becomes missing. Raw 0 becomes −32 dBZ. A valid zero rain rate remains zero. |
| T1 | Store UTC time as a strictly increasing 1D datetime coordinate. Numeric time requires a unit and epoch. | Convert 16:10 UTC+8 to 08:10 UTC on the same date. |

## observations.zarr

Use (time, y, x) or (time, latitude, longitude). Keep actual observations only. Gaps are permitted at multiples of the cadence. Report missing frames separately and check model continuity before inference. Do not infer the duration of a scan from its repetition rate.

For interval products, link time to time_bounds(time, nv) through its bounds attribute. Each pair is a start and an exclusive end. State the statistic in the field's cell_methods. A mean of 6 mm/h over 30 minutes implies 3 mm. A total of 6 mm over the same interval implies 6 mm. An instantaneous rate alone does not imply either amount.

## forecast.zarr

Use one scalar UTC forecast_reference_time and one positive duration lead_time(time) per valid time. Encode durations as seconds. Each time equals forecast_reference_time plus lead_time. Consecutive leads differ by cadence_seconds, measured on the output. The first lead can exceed one step. Irregular output spacing is outside this draft.

Keep G1, G2 and V1 for the actual output grid and predicted quantity. Require model_name and model_version. A deterministic forecast uses the observation dimension order. For ensembles, prepend ensemble_member with a unique integer coordinate for each member. Do not confuse ensemble members with lead times.

For legacy files validate the time equation and uniqueness first. Swap the lead_time dimension to time, keeping lead_time as a coordinate. Rename member to ensemble_member where present. See [the reversible layout check](../../check_forecast_layout.py).

## Limits of validation

Run `python validate.py observations PATH` or `python validate.py forecast PATH` from the guide directory. The CLI checks for consolidated v2 metadata, reads the decoded arrays and returns a nonzero exit code on failure. Each reported field includes a suggested correction.

The validator checks the draft version, dimensions, timestamp order, cadence, interval bounds when supplied, units on the spatial axes, axis ordering, coordinate ranges, the WKT mapping name, infinite values and forecast consistency. Use `m`, `degrees_north` and `degrees_east` for the projected and geographic coordinate units. Include the CRS WKT in `crs_wkt` or `spatial_ref`. The check cannot confirm that projection parameters describe the original source or that the physical variable name and units are scientifically correct. Confirm the datum, encoding, permitted use and measurement meaning independently. Check model history length, accepted variable, grid spacing and region against the model declaration.
