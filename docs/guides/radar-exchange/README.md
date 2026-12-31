# NiB forecast exchange

Start with the [App guide](../data-reader/APP_INTEGRATION.md) for an end-to-end CMA example and [reader configurations](../data-reader/README.md) for the supported observations.

- [Radar format and naming rules](specs/0.1.0-draft/radar.md)
- [Model container contract and CMA build](model-container.md)
- [DMI and DPC compatibility images](../../../scripts/forecast_containers/README.md)
- [Model declaration template](../../templates/model/declaration.json)

## Offline format check

From this directory, install requirements.txt in a Python 3.12 environment and run `python test_tutorial.py` for a synthetic round trip. Use `python -m unittest test_exchange` to check validation, migration and filenames. These checks do not require model weights.
