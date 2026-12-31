# Offline forecast container checks

Run from the exchange branch root. This compatibility layer uses the installed
DMI and DPC CPU runtimes. Their base images supply NIB_ZARR_MODEL. No weights
or observations belong in the build context. Use a minimal context containing
this directory and utils/forecast_products.py.

```sh
docker build --network=none --build-arg BASE=nib-zarr-pysteps_lk_dmi_fullrange:draft2 -f scripts/forecast_containers/Dockerfile -t nib-dmi:forecast .
docker build --network=none --build-arg BASE=nib-zarr-irene:draft2 -f scripts/forecast_containers/Dockerfile -t nib-dpc:forecast .
```

Use the DPC reader default 256 × 256 crop or a larger grid covering it. Provide six 5-minute frames. The DMI model uses the latest three 10-minute frames in a finite window. Both accept increasing or decreasing northing. The output is ordered by increasing northing.

Mount the consolidated observations store at /obs read-only and a fresh output
directory at /out. Pass `--zarr /obs dbz /out/forecast.zarr` for DMI or
`--zarr /obs rain_rate /out/forecast.zarr` for DPC. Mount the IRENE artifacts
at /app/artifacts/v1 read-only. Use the existing CMA NowcastNet Dockerfile and
runner with reflectivity. Validate each result with
`python docs/guides/radar-exchange/validate.py forecast PATH`.

The output products are radar_reflectivity, precipitation_rate and
composite_reflectivity respectively. model_description stays in the model
declaration. Automatic metadata transfer remains open for review.
