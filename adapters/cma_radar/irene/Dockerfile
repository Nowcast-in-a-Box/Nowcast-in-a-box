FROM ghcr.io/sinapse-inpe/irene-nowcast@sha256:b4f89946c9951a2895092c43588bce70c53708ef064fbb4a71b4d22872b13d03
WORKDIR /opt/nib
COPY interfaces interfaces
COPY utils utils
COPY adapters/dpc_sri_geotiff adapters/dpc_sri_geotiff
COPY adapters/cma_radar/irene adapters/cma_radar/irene
ENV PYTHONPATH=/opt/nib
ENTRYPOINT ["/opt/venv/bin/python", "-m", "adapters.cma_radar.irene.adapter"]
