# NiB forecast exchange

Start with the [App integration guide](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/blob/feat/data-reader/docs/guides/data-reader/APP_INTEGRATION.md) for the two-checkout workflow and a CMA example. This branch builds the forecast containers. Use the [Data Reader branch](https://github.com/Nowcast-in-a-Box/Nowcast-in-a-box/tree/feat/data-reader) for observation generation.

- [Radar format and naming rules](specs/0.1.0-draft/radar.md)
- [Model container contract and CMA build](model-container.md)
- [DMI and DPC compatibility images](../../../scripts/forecast_containers/README.md)
- [Model declaration template](../../templates/model/declaration.json)

## Offline format check

From this directory, install requirements.txt in a Python 3.12 environment and run `python test_tutorial.py` for a synthetic round trip. Use `python -m unittest test_exchange` to check validation, migration and filenames. These checks do not require model weights.
