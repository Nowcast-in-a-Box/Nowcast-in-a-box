"""Offline satellite reader helpers for the NiB observations draft."""

from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from interfaces.data import DeclaredDataAdapter, bundle_from_parts
from interfaces.errors import ConstraintError
from utils.model_contract import utc


class Satellite(DeclaredDataAdapter):
    def validate(self, request):
        super().validate(request)
        if (
            request.interval_minutes != self.capabilities().native_cadence_minutes
            or len(set(request.channels)) != len(request.channels)
        ):
            raise ConstraintError("Use the native cadence and distinct channels")
        utc(request.initial_time)

    def load(self, request):
        self.validate(request)
        ds = self.read(request)
        if ds.sizes["time"] != request.history_steps:
            raise ConstraintError("Incomplete history")
        data = {}
        files = {}
        for i, t in enumerate(ds.time.values):
            key = str(t) + "Z"
            data[key] = {
                k: v.isel(time=i) for k, v in ds.data_vars.items() if v.ndim == 3
            }
            files[key] = {
                k: [str(ds[k].attrs.get("source_file", request.data_dir))]
                for k in data[key]
            }
        if len(data) != request.history_steps:
            raise ConstraintError("Duplicate times")
        return bundle_from_parts(
            request.source,
            request,
            data,
            files,
            dict(
                n_times=len(data),
                n_channel_fields=sum(map(len, data.values())),
                dataset=ds,
            ),
        )


def times(r):
    end = utc(r.initial_time)
    return [
        end - timedelta(minutes=i * r.interval_minutes)
        for i in reversed(range(r.history_steps))
    ]


def write_satellite(bundle, path):
    import xarray as xr

    target = Path(path)
    if target.exists():
        raise FileExistsError(target)
    ds = bundle["metadata"]["dataset"]
    target.parent.mkdir(parents=True, exist_ok=True)
    enc = {
        k: dict(
            chunks=tuple(
                1 if d == "time" else min(n, 250) for d, n in zip(a.dims, a.shape)
            )
        )
        for k, a in ds.variables.items()
        if a.ndim
    }
    with TemporaryDirectory(dir=target.parent) as tmp:
        out = Path(tmp) / "observations.zarr"
        ds.to_zarr(out, mode="w-", zarr_format=2, consolidated=True, encoding=enc)
        with xr.open_zarr(out, consolidated=True, chunks=None) as saved:
            xr.testing.assert_identical(ds, saved.load())
        out.rename(target)
    return target
