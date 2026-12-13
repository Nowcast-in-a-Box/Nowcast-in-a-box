"""Experimental CMA CREF bridge for the pinned IRENE runtime."""

import json
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import rasterio

from adapters.dpc_sri_geotiff.ingest import irene_config, stamp, utc
from adapters.dpc_sri_geotiff.irene_converter.run import convert
from interfaces.fields import Forecast
from utils.stored_fields import StoredFields, save_manifest


def interpolate(values, minutes, step):
    i, r = divmod(minutes, step)
    if not r:
        return values[i]
    return (values[i] * (step - r) + values[i + 1] * r) / step


def rain(dbz):
    return np.where(dbz > 0, (10 ** (dbz / 10) / 200) ** (1 / 1.6), 0)


def reflectivity(rate):
    return np.maximum(0, 10 * np.log10(200 * np.maximum(rate, 1e-8) ** 1.6))


def run(root):
    from irene_nowcast import entrypoint as runtime

    fields = StoredFields(root)
    obs = fields.observations(SimpleNamespace(context_frames=6))
    output_grid = obs.grid
    mixed = "fine_context" in fields.manifest["observations"]
    if mixed:
        fields.manifest["observations"]["context"] = fields.manifest["observations"][
            "fine_context"
        ]
        obs = fields.observations(SimpleNamespace(context_frames=6))
    height, width = obs.values.shape[-2:]
    if any(n < 128 or n > 1024 or n % 32 for n in (width, height)):
        raise ValueError("Unsupported IRENE domain dimensions")
    if mixed and (height, width) != (384, 384):
        raise ValueError("Mixed runs require a 384 km square")
    init = utc(obs.times[-1])
    if (obs.source, obs.variable_id, obs.units, obs.values.shape) != (
        "cma_radar",
        "CREF",
        "dBZ",
        (6, height, width),
    ) or any(
        init - utc(t) != timedelta(minutes=(5 - i) * 6) for i, t in enumerate(obs.times)
    ):
        raise ValueError("Expected six consecutive 6-minute CMA CREF frames")
    if np.any(obs.mask) or not np.isfinite(obs.values).all():
        raise ValueError(
            "IRENE requires complete radar coverage. Choose another region."
        )
    west, north = -width * 500, height * 500
    axes = {
        "x": west + 500 + np.arange(width) * 1000,
        "y": -north + 500 + np.arange(height) * 1000,
    }
    if obs.grid.get("axis_units") != "m" or any(
        not np.allclose(obs.grid[k], axes[k]) for k in ("x", "y")
    ):
        raise ValueError("Expected a centred 1 km CMA grid")
    crs = obs.grid["crs"]
    if not rasterio.crs.CRS.from_string(crs).is_projected:
        raise ValueError("Expected a projected grid")
    runtime.NATIVE_GRID = runtime.Grid(crs, west, north, 1000, 1000, width, height)
    config = irene_config(axes)
    config["product"] = "cma_cref_proxy"
    work = root / "irene-cma"
    scans = work / "scans"
    scans.mkdir(parents=True, exist_ok=True)
    path = work / "config.json"
    path.write_text(json.dumps(config))
    rates = rain(obs.values)
    for lag in range(25, -1, -5):
        dt = init - timedelta(minutes=lag)
        arr = interpolate(rates, 30 - lag, 6)[::-1]
        with rasterio.open(
            scans / dt.strftime("dpc_sri.%Y%m%d%H%M.tif"),
            "w",
            driver="GTiff",
            width=width,
            height=height,
            count=1,
            dtype="float32",
            crs=crs,
            transform=rasterio.transform.from_origin(west, north, 1000, 1000),
        ) as dst:
            dst.write(arr, 1)
    output = work / "outputs"
    code = runtime.main(
        [
            "--config",
            str(path),
            "--source",
            "local",
            "--input-dir",
            str(scans),
            "--output-dir",
            str(output),
            "--steps",
            "12",
            "--device",
            "cpu",
        ]
    )
    if code:
        raise RuntimeError(f"IRENE failed with exit code {code}")

    def restore(fc):
        if (
            utc(fc.init_time) != init
            or tuple(fc.lead_minutes) != tuple(range(5, 61, 5))
            or fc.values.shape != (4, 12, height, width)
            or not np.isfinite(fc.values).all()
            or any(not np.allclose(fc.grid[k], axes[k]) for k in ("x", "y"))
            or rasterio.crs.CRS.from_string(fc.grid["crs"])
            != rasterio.crs.CRS.from_string(crs)
        ):
            raise ValueError("Unexpected IRENE output grid, members or time range")
        agg = fc.values
        if mixed:
            agg = agg.reshape(4, 12, 128, 3, 128, 3).mean(axis=(3, 5))
        agg = agg.swapaxes(0, 1)
        leads = tuple(range(6, 61, 6))
        values = reflectivity(
            np.stack([interpolate(agg, t - 5, 5) for t in leads], axis=1)
        )
        return Forecast(
            "CREF",
            "dBZ",
            values.astype("float32"),
            tuple(stamp(init + timedelta(minutes=t)) for t in leads),
            output_grid,
            ~np.isfinite(values),
            stamp(init),
            leads,
        )

    convert(root, output, transform=restore)
    manifest = StoredFields(root).manifest
    manifest["forecasts"]["irene"]["converter"].update(
        profile="cma-irene-v1",
        experimental=True,
        relation="Z=200 R^1.6",
        spatial="CMA to 1 km LAEA"
        + ("; 3 km area mean for comparison" if mixed else ""),
        temporal="linear in rain rate, 6 to 5 to 6 minutes",
        warning="CREF-derived rain proxy. Local calibration and fine-tuning recommended.",
    )
    save_manifest(root, manifest)


if __name__ == "__main__":
    run(Path("/run"))
