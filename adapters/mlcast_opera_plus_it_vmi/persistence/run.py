"""Eulerian persistence reference for VMI."""
from datetime import timedelta
from hashlib import sha256
from pathlib import Path

import numpy as np
from interfaces.fields import Forecast
from utils.model_contract import utc
from utils.stored_fields import StoredFields, add_forecast


def main():
    access = StoredFields("/run")
    desc = access.manifest["observations"]["context"]
    cube = access.cube(desc)
    if desc["variable"] != "vmi" or desc["unit"] != "dBZ" or cube["mask"].any():
        raise ValueError("A complete VMI context is required")
    init = desc["times"][-1]
    leads = tuple(range(5,101,5))
    times = tuple((utc(init)+timedelta(minutes=n)).strftime("%Y-%m-%dT%H:%M:%SZ") for n in leads)
    grid = {**desc["grid"],"x":cube["x"],"y":cube["y"]}
    data = np.repeat(cube["values"][-1:], len(leads), axis=0)
    forecast = Forecast("vmi","dBZ",data,times,grid,~np.isfinite(data),init,leads)
    digest = sha256(Path(__file__).read_bytes()).hexdigest()
    add_forecast("/run","persistence","1.0.0",digest,forecast)
