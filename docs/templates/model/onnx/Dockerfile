FROM python:3.12-slim@sha256:a6e34c598f2467ed0e9a8d349809fcd8b5c603269512df273a0bb1784edc11b1
WORKDIR /app
COPY adapters/cma_radar/nowcastnet/requirements.txt /tmp/model.lock
RUN pip install --no-cache-dir -r /tmp/model.lock
COPY interfaces interfaces
COPY utils utils
COPY adapters/zarr_model_runner.py model_run.py
COPY docs/templates/model/zarr_io.py zarr_io.py
COPY docs/templates/model/onnx/adapter.py onnx_adapter.py
ENV NIB_ADAPTER_MODULE=onnx_adapter
ENTRYPOINT ["python", "model_run.py"]
