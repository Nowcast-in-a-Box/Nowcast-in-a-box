"""Same-grid deterministic model template for the NiB Zarr runner.

Import or copy these helpers into the model adapter. The runner handles storage.
Keep the model's own normalization and missing-data policy inside the adapter.
"""

from datetime import timedelta

import numpy as np

from interfaces.fields import Forecast
from utils.model_contract import utc, validate_forecast


def prepare_input(adapter, observations):
    """Return a private batch of one and the information needed to decode it."""
    adapter.validate_input(observations)
    if np.any(observations.mask):
        raise ValueError("this example backend needs complete input frames")
    batch = np.ascontiguousarray(observations.values[None], dtype=np.float32)
    return batch, observations


def unpack_output(adapter, observations, batch):
    """Convert physical output [1, lead, y, x] into a NiB Forecast."""
    output = adapter.output_specification()
    if output.grid != "input":
        raise ValueError("this template requires the original grid")
    leads = output.lead_minutes
    expected = (1, len(leads), *output.spatial)
    if batch.shape != expected or batch.dtype != np.float32:
        raise ValueError(f"expected a float32 batch with shape {expected}")
    values = batch[0]
    if np.isinf(values).any():
        raise ValueError("infinite forecast values")
    initial = observations.times[-1]
    valid = tuple(
        (utc(initial) + timedelta(minutes=step)).isoformat().replace("+00:00", "Z")
        for step in leads
    )
    forecast = Forecast(
        variable_id=output.variable_id,
        units=output.units,
        values=values,
        times=valid,
        grid=observations.grid,
        mask=np.isnan(values),
        init_time=initial,
        lead_minutes=leads,
    )
    validate_forecast(forecast, output, observations)
    return forecast
