# NiB radar data exchange | Working draft

[Observation and forecast rules, 0.1.0-draft](specs/0.1.0-draft/radar.md)

- [Export observations with the NiB data readers](reader-integration.md)
- [Implement and test the model container interface](model-container.md)

## Offline quick start

Use Python 3.12. From the directory containing this README, install the [tested dependencies](requirements.txt) once in an isolated environment with `python -m pip install -r requirements.txt`. The examples then run offline. Use a new output directory for each run. No credentials or weights are required.

```sh
python synthetic.py tutorial
python validate.py observations tutorial/dmi/observations.zarr
python model_io.py --input-zarr tutorial/dmi/observations.zarr --field dbz --forecast-steps 2 --output-zarr tutorial/dmi/forecast.zarr
python validate.py forecast tutorial/dmi/forecast.zarr
```

Expect two forecast frames of 8 rows and 10 columns. Substitute dpc and rain_rate or cma and reflectivity to exercise other layouts. All three generated examples use invented values, including a missing pixel. The DMI example also includes no echo at −32 dBZ. The geographic example uses a synthetic WGS 84 grid, which does not establish the datum of any operational CMA product.

The validator checks decoded structure. A zero exit status does not certify the accuracy of a physical quantity, suitability for a model, licence or provenance. Missing observation frames are allowed at multiples of the nominal interval. This demonstration model requires consecutive inputs.

## Convert packed radar values

Install h5py for this exercise. The example creates a tiny teaching file with projected axes in metres, WKT, UTC seconds since 1970 and a packed DBZH field. It illustrates the mapping a reader performs. Operational ODIM files have a different hierarchy.

```sh
python packed_demo.py --generate radar.h5 packed.zarr
python validate.py observations packed.zarr
```

Raw 255 becomes NaN. Raw 0 indicates no detected echo (−32 dBZ). Raw 100 gives 18 dBZ after applying gain 0.5 and offset −32. Run `python test_tutorial.py` to repeat all six commands in an isolated folder and verify these values. Run `python -m unittest -v test_exchange` for acceptance and rejection tests.

## Reference sizes from local integration tests

The persistence model repeats the last observation at each lead. It checks the saved values, coordinates, metadata and valid-time equation after reopening the output. It refuses to replace existing stores.

| Local profile | Field | Output shape with two leads | Unit |
|---|---|---|---|
| dmi | dbz | 2 × 672 × 454 | dBZ |
| dpc | rain_rate | 2 × 256 × 256 | mm h⁻¹ |
| cma | reflectivity | 2 × 201 × 201 | dBZ |

## Model contract

Each observation field uses (time, y, x) or (time, latitude, longitude). Keep the native spatial grid. The field identifies the physical quantity, units and CRS through standard_name, long_name, units and grid_mapping. The demo assumes consecutive UTC scans at cadence_seconds and requires one or more frames.

The last observation sets forecast_reference_time. The first forecast is one cadence later. Each time equals forecast_reference_time + lead_time. For example, a 09:00 UTC start and 600 s cadence give valid times of 09:10 and 09:20 UTC. Output includes model_name and model_version.

The proposed ensemble layout prepends ensemble_member. The demo is deterministic. The separate check_forecast_layout.py tests the conversion of existing NiB forecasts with lead_time as the dimension and member as the optional ensemble dimension.

## Regression checks

From the repository root, run `python scripts/check-radar-exchange.py` with the guide dependencies installed. The check exercises the reader, standalone model interface, invalid inputs, forecast migration and README commands. Skipped integration tests fail this check. No Docker image, private sample, checkpoint or network access is needed during the test.

## Read an earlier NiB forecast

Run `python migrate_forecast.py old.zarr new.zarr` to produce a validated copy. This swaps the dimension from `lead_time` to `time`, renames `member` to `ensemble_member` and maps `model_id` to `model_name`. A missing cadence can be recovered only from at least two regularly spaced valid times. The command rejects conflicting names and existing destinations. It verifies equality after reopening the new store and leaves the original untouched.
