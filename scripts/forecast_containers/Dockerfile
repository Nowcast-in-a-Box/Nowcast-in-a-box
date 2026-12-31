# Build from the repository root with --target dmi or --target irene.
ARG PYTHON_BASE=python:3.12-slim@sha256:a6e34c598f2467ed0e9a8d349809fcd8b5c603269512df273a0bb1784edc11b1
ARG DMI_BASE=nib-pysteps-lk:cma-1
ARG IRENE_BASE=ghcr.io/sinapse-inpe/irene-nowcast@sha256:b4f89946c9951a2895092c43588bce70c53708ef064fbb4a71b4d22872b13d03
FROM scratch AS wheels
FROM ${PYTHON_BASE} AS exchange
ARG PIP_NO_INDEX=0
COPY scripts/forecast_containers/requirements.txt /tmp/exchange.txt
RUN --mount=type=bind,from=wheels,target=/wheels \
    python -m pip install --no-cache-dir --no-deps --find-links=/wheels \
    --target=/opt/nib_zarr -r /tmp/exchange.txt
COPY utils/forecast_products.py scripts/forecast_containers/entry.py /opt/nib_zarr/

FROM ${DMI_BASE} AS dmi
COPY --from=exchange /opt/nib_zarr /opt/nib_zarr
ENV NIB_ZARR_MODEL=pysteps_lk_dmi_fullrange MPLCONFIGDIR=/tmp/mpl
USER 10001:10001
ENTRYPOINT ["python", "/opt/nib_zarr/entry.py"]
CMD []

FROM ${IRENE_BASE} AS irene
COPY --from=exchange /opt/nib_zarr /opt/nib_zarr
ENV NIB_ZARR_MODEL=irene MPLCONFIGDIR=/tmp/mpl
USER 10001:10001
ENTRYPOINT ["python", "/opt/nib_zarr/entry.py"]
CMD []
