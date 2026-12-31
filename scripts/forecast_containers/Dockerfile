ARG BASE=nib-zarr-pysteps_lk_dmi_fullrange:draft2
FROM ${BASE}
COPY utils/forecast_products.py /opt/nib_zarr/forecast_products.py
COPY scripts/forecast_containers/entry.py /opt/nib_zarr/entry.py
ENTRYPOINT ["python", "/opt/nib_zarr/entry.py"]
