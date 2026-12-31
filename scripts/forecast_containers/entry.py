"""Read projected NiB observation Zarr v2 and write a single forecast run."""

import os
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import zarr
from forecast_products import forecast_product
from numcodecs import Zstd


def check(ok, msg):
    if not ok:
        raise ValueError(msg)


def read_time(a):
    unit, base = a.attrs["units"].split(" since ")
    scale = {
        "days": 86400,
        "hours": 3600,
        "minutes": 60,
        "seconds": 1,
        "milliseconds": 0.001,
        "microseconds": 1e-6,
        "nanoseconds": 1e-9,
    }[unit]
    dt = datetime.fromisoformat(base.strip().replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    t = dt.timestamp() + a[:] * scale
    check(
        np.isfinite(t).all() and (t == np.rint(t)).all(), "Expected whole UTC seconds"
    )
    return t.astype("i8")


def irene(ds, t, x, y, source, output):
    import torch
    from irene_nowcast import entrypoint as e
    from nowcast_runtime.pipeline import apply_stages
    from nowcast_runtime.ports import Frame, Prediction
    from rasterio.crs import CRS

    torch.set_num_threads(2)
    args = e.parser().parse_args(
        [
            "--config",
            "/app/config/default.json",
            "--source",
            "local",
            "--input-dir",
            source,
            "--output-dir",
            str(Path(output).parent),
            "--steps",
            "12",
            "--device",
            "cpu",
            "--threads",
            "2",
        ]
    )
    dep, _ = e.compose(args)
    g = dep.grid
    check(
        CRS.from_wkt(ds["crs"].attrs["crs_wkt"]) == CRS.from_string(g.crs),
        "Unexpected DPC projection",
    )
    col = np.where(np.isclose(x, g.west + 500, atol=0.01, rtol=0))[0]
    row = np.where(np.isclose(y, g.north - 500, atol=0.01, rtol=0))[0]
    check(len(col) == len(row) == 1, "DPC grid does not cover configured IRENE domain")
    # The ingest crop is south-first, while native DPC files are north-first.
    north_first = y[1] < y[0]
    first = int(row[0]) if north_first else int(row[0]) + 1 - g.height
    check(first >= 0, "DPC grid starts inside the IRENE domain")
    sy = slice(first, first + g.height)
    sx = slice(int(col[0]), int(col[0]) + g.width)
    v = ds["rain_rate"][:, sy, sx].astype("f4")
    check(v.shape == (6, g.height, g.width), "Incomplete DPC window")
    check(
        not np.isinf(v).any() and not (v == -9999).any(),
        "Decode DPC missing pixels as NaN",
    )
    if not north_first:
        v = v[:, ::-1, :].copy()
    loaded = dep.load()
    pred = loaded.predictor
    check(
        len(pred.window) == len(t)
        and pred.step.total_seconds() == 300
        and pred.grid == g,
        "Wrong IRENE window",
    )
    frames = []
    for tm, a in zip(t, v):
        dt = datetime.fromtimestamp(int(tm), timezone.utc)
        f = Frame(a[None], np.isnan(a[None]), dep.decoder.units, g, dt)
        frames.append(apply_stages(f, dep.input_stages(loaded.preprocess)))
    missing = np.any([f.missing for f in frames], axis=(0, 1), keepdims=True)[0]
    inp = loaded.transform.forward(np.stack([f.values for f in frames]))
    out = []
    for lead, field in enumerate(pred.leads(inp, 12), 1):
        r = Prediction(
            loaded.transform.inverse(field),
            np.broadcast_to(missing, field.shape).copy(),
            lead,
            dt + lead * pred.step,
        )
        r = apply_stages(r, dep.output_stages(loaded.postprocess))
        out.append(np.where(r.missing, r.values.dtype.type(np.nan), r.values)[:, 0])
    # NiB's reference converter uses increasing northing.
    return np.stack(out, axis=1)[:, :, ::-1, :], sy, sx, north_first


def pysteps(ds, y):
    from pysteps import motion, nowcasts

    v = np.ascontiguousarray(ds["dbz"][-3:], dtype="f4")
    flip = y[1] < y[0]
    if flip:
        v = v[:, ::-1, :].copy()
    check(np.isfinite(v).all(), "LK needs three complete frames")
    velocity = np.asarray(motion.get_method("LK")(v), dtype="f4")
    out = nowcasts.get_method("extrapolation")(
        v[-1], velocity, 12, extrap_kwargs={"outval": "min"}
    )
    check(np.isfinite(out).all(), "Invalid LK result")
    return np.asarray(out, dtype="f4"), slice(None), slice(None), flip


def main():
    import argparse

    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--zarr", nargs=3, required=True)
    source, key, output = parser.parse_args().zarr
    check(
        (Path(source) / ".zmetadata").is_file(),
        "Expected consolidated observation Zarr",
    )
    check(
        Path(output).suffix == ".zarr" and not Path(output).exists(),
        "Expected a fresh forecast Zarr",
    )
    check(
        not Path(output).resolve().is_relative_to(Path(source).resolve()),
        "Input must remain read-only",
    )

    model = os.environ["NIB_ZARR_MODEL"]
    spec = {
        "irene": (
            "dpc_sri_geotiff",
            "rain_rate",
            "mm h-1",
            300,
            1000,
            -1000,
            "transverse_mercator",
        ),
        "pysteps_lk_dmi_fullrange": (
            "dmi_odim_fullrange",
            "dbz",
            "dBZ",
            600,
            500,
            500,
            "stereographic",
        ),
    }
    product, var, unit, step, dx, dy, proj = spec[model]
    check(key == var, "Unexpected variable")
    ds = zarr.open_consolidated(source, mode="r")
    check(
        ds.attrs["source_product"] == product and ds.attrs["cadence_seconds"] == step,
        "Unexpected source or cadence",
    )
    check(ds.attrs["nib_spec_version"] == "0.1.0-draft", "Unsupported draft")
    a = ds[var]
    check(
        a.attrs["units"] == unit
        and a.attrs["grid_mapping"] == "crs"
        and a.attrs["_ARRAY_DIMENSIONS"] == ["time", "y", "x"],
        "Wrong variable metadata",
    )
    check(ds["crs"].attrs["grid_mapping_name"] == proj, "Incorrect projection")
    t = read_time(ds["time"])
    x, y = ds["x"][:], ds["y"][:]
    check(
        a.shape == (len(t), len(y), len(x))
        and (len(t) == 6 if model == "irene" else len(t) >= 3)
        and np.all(np.diff(t) == step),
        "Expected six consecutive DPC frames or at least three DMI frames",
    )
    check(
        all(ds[k].attrs["units"] == "m" for k in ("x", "y"))
        and np.allclose(np.diff(x), dx)
        and len(y) > 1
        and (np.allclose(np.diff(y), dy) or np.allclose(np.diff(y), -dy)),
        "Check grid orientation and spacing",
    )
    target = Path(output)
    check(not target.exists(), "Choose an empty output directory")
    if model == "irene":
        v, sy, sx, flip = irene(ds, t, x, y, source, output)
    else:
        v, sy, sx, flip = pysteps(ds, y)
    order = slice(None, None, -1 if flip else 1)
    dims = ["time", "y", "x"]
    count = 12
    expected = (count, len(y[sy]), len(x[sx]))
    ensemble = model == "irene"
    if ensemble:
        expected = (4,) + expected
        dims.insert(0, "ensemble_member")
    check(v.shape == expected and not np.isinf(v).any(), "Wrong forecast layout")
    leads = np.arange(1, count + 1) * step
    intervals = np.diff(leads)
    check(
        np.all(intervals == intervals[0]) and intervals[0] > 0, "Expected regular leads"
    )
    tmp = target.with_name("." + target.name + ".partial")
    root = zarr.open_group(str(tmp), mode="w-")
    root.attrs.update(
        nib_spec_version=ds.attrs["nib_spec_version"],
        source_product=product,
        forecast_product=forecast_product(var),
        model_name=model,
        cadence_seconds=int(intervals[0]),
        model_version="0.1.0",
    )
    for name in ("license", "attribution"):
        if name in ds.attrs:
            root.attrs[name] = ds.attrs[name]

    def put(name, data, dims, attrs, chunks=None):
        arr = root.create_dataset(
            name,
            data=np.asarray(data),
            chunks=chunks,
            fill_value=None,
            compressor=Zstd(level=3),
        )
        arr.attrs.update(dict(attrs, _ARRAY_DIMENSIONS=dims))

    put("crs", ds["crs"][()], [], dict(ds["crs"].attrs))
    for k, w in [("x", x[sx]), ("y", y[sy][order])]:
        put(k, w, [k], dict(ds[k].attrs))
    for k in ("latitude", "longitude"):
        put(k, ds[k][sy, sx][order], ["y", "x"], dict(ds[k].attrs))
    clock = dict(
        units="seconds since 1970-01-01 00:00:00", calendar="proleptic_gregorian"
    )
    put(
        "forecast_reference_time",
        t[-1],
        [],
        dict(clock, standard_name="forecast_reference_time"),
    )
    put(
        "lead_time",
        leads,
        ["time"],
        dict(units="seconds", standard_name="forecast_period"),
    )
    put("time", t[-1] + leads, ["time"], dict(clock, standard_name="time"))
    if ensemble:
        put(
            "ensemble_member",
            np.arange(v.shape[0]),
            ["ensemble_member"],
            dict(standard_name="realization", units="1"),
        )
    put(
        var,
        v,
        dims,
        dict(
            standard_name=a.attrs["standard_name"],
            long_name="Forecast " + a.attrs["long_name"],
            units=unit,
            grid_mapping="crs",
            coordinates="lead_time latitude longitude forecast_reference_time",
        ),
        (1,) * (v.ndim - 2) + v.shape[-2:],
    )
    zarr.consolidate_metadata(str(tmp))
    tmp.rename(target)
    print(model, var, v.shape, unit, target)


if __name__ == "__main__":
    main()
