# DMI and DPC forecast images

Build from the repository root with Docker BuildKit on Linux x86-64. The two targets use the same Zarr entry point and install the exchange dependencies from [requirements.txt](requirements.txt). Start with `git submodule update --init --recursive`. For CMA NowcastNet use the [CMA build instructions](../../docs/guides/radar-exchange/model-container.md).

## DMI fullRange and pySTEPS LK

This optical-flow method requires no trained weights. Reuse the existing NiB pySTEPS runtime or build it with the first command. Only the runtime libraries are reused. The DMI entry point reads the last three complete 10-minute frames.

```sh
docker build -f adapters/cma_radar/pysteps_lk/Dockerfile -t nib-pysteps-lk:cma-1 .
docker build --target dmi -f scripts/forecast_containers/Dockerfile -t nib-dmi:integration .
```

Set OBS to the absolute path of the DMI observations.zarr directory. Set OUT to a new writable directory. Both examples use a read-only input and run without networking.

```sh
docker run --rm --pull=never --network none \
  -v "$OBS:/obs:ro" -v "$OUT:/out" nib-dmi:integration \
  --zarr /obs dbz /out/forecast.zarr
```

## DPC SRI and IRENE

The IRENE target uses the upstream image pinned in [runtime.yaml](../../adapters/dpc_sri_geotiff/irene/runtime.yaml). Reuse the matching inference artifacts. Set IRENE_ARTIFACTS to the absolute directory containing the pinned irene.pt and its companion files, or the name of an existing Docker volume with that layout. Check the file against the SHA-256 in runtime.yaml. The weights remain outside Git and the image.

```sh
docker build --target irene -f scripts/forecast_containers/Dockerfile -t nib-irene:integration .
docker run --rm --pull=never --network none \
  -v "$IRENE_ARTIFACTS:/app/artifacts/v1:ro" \
  -v "$OBS:/obs:ro" -v "$OUT:/out" nib-irene:integration \
  --zarr /obs rain_rate /out/forecast.zarr
```

Use six 5-minute frames covering the configured 256 × 256 crop. Both targets accept either northing order and write increasing northing. The output folder must be writable by UID 10001. Validate the result with `python docs/guides/radar-exchange/validate.py forecast "$OUT/forecast.zarr"`.

For an offline build, preload the base images and pass `--build-context wheels=/absolute/wheelhouse --build-arg PIP_NO_INDEX=1 --network=none` to the target build with a complete Python 3.12 Linux wheel set. Use a separate directory for the wheelhouse.
