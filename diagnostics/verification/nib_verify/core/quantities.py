"""Additive quantities.

The module persists *counts and sums*, never ratios.  That single choice is what
makes a threshold change a re-aggregation instead of a re-run: every metric in
:mod:`nib_verify.core.metrics` is a pure function of the numbers produced here.

**One name per family, here and everywhere.** The name below is the key in a
config file, the key in the store, the key a metric declares it reads, and —
with the underscore opened out — the heading on the review page. Two vocabularies
would mean a translation table, and a translation table is how a metric ends up
sitting in a family it does not live in without anything noticing.

Rows are shared inside a family: adding ``ets`` next to ``csi`` costs no new
row, because both read the same ``H F M C``.  Adding a *level* does add rows —
a level is a threshold.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

#: the columns every family's key starts with
BASE_KEY = ("group_id", "member", "init_time", "valid_time", "lead_minutes")


@dataclass(frozen=True)
class Family:
    """One additive block: what is stored, and what its metrics answer.

    ``columns`` are the additive quantities and the only things ever summed.
    ``samples`` are which of them count valid samples, which a weighted mean
    needs and which is not the same question as how many rows there are.
    ``extra_key`` is what makes the key shape differ between families — a
    threshold, a neighbourhood, or neither.

    ``mean_columns`` are columns aggregated by ``AVG`` instead of ``SUM`` —
    for the final-value families (spectral), where the stored number is
    already a score and the only honest time aggregation is the mean of
    scores, not their sum.
    """

    name: str
    label: str
    columns: tuple[str, ...]
    samples: tuple[str, ...]
    extra_key: tuple[str, ...] = ()
    mean_columns: tuple[str, ...] = ()
    added_by_default: bool = False

    @property
    def key_columns(self) -> tuple[str, ...]:
        return BASE_KEY + self.extra_key

    @property
    def needs_level(self) -> bool:
        return "level" in self.extra_key

    @property
    def needs_window(self) -> bool:
        return "half_window" in self.extra_key

    @property
    def table(self) -> str:
        return f"q_{self.name}"


#: Every family there is. The order is the order they are shown in, and the
#: three defaults come first because that is the order they are created in.
FAMILIES: tuple[Family, ...] = (
    Family(
        "continuous", "Continuous", ("T", "E", "A", "S"), ("T",), added_by_default=True
    ),
    Family(
        "yes_or_no",
        "Binarization",
        ("H", "F", "M", "C"),
        ("H", "F", "M", "C"),
        ("level",),
        added_by_default=True,
    ),
    Family(
        "spatial",
        "Spatial",
        ("pob", "pfo", "fbs", "n_valid"),
        ("n_valid",),
        ("level", "half_window"),
        added_by_default=True,
    ),
    #: moments holds every key-less scalar block: the correlation/SSIM six
    #: sums, plus the spectral-distance score (``value``) — the same row,
    #: different columns, and the only one aggregated by mean, not by sum.
    Family(
        "moments",
        "Moments",
        ("T", "MX", "MY", "SX", "SY", "SXY", "value"),
        ("T",),
        mean_columns=("value",),
    ),
)


FAMILY_OF: dict[str, Family] = {f.name: f for f in FAMILIES}

#: the families whose key carries a threshold, and those that carry a window
LEVEL_FAMILIES = tuple(f.name for f in FAMILIES if f.needs_level)
WINDOW_FAMILIES = tuple(f.name for f in FAMILIES if f.needs_window)


def categorical(
    truth: np.ndarray, prediction: np.ndarray, level: float, valid: np.ndarray
) -> dict[str, float]:
    """Contingency counts at one threshold: ``H F M C``.

    ``H`` hits, ``F`` false alarms, ``M`` misses, ``C`` correct negatives.
    Only points where both sides are valid are counted.
    """
    t = np.asarray(truth)[valid] >= level
    p = np.asarray(prediction)[valid] >= level
    return {
        "H": float(np.count_nonzero(t & p)),
        "F": float(np.count_nonzero(~t & p)),
        "M": float(np.count_nonzero(t & ~p)),
        "C": float(np.count_nonzero(~t & ~p)),
    }


def continuous(
    truth: np.ndarray, prediction: np.ndarray, valid: np.ndarray
) -> dict[str, float]:
    """Error sums: ``T`` count, ``E`` signed sum, ``A`` absolute sum, ``S`` squares."""
    t = np.asarray(truth, dtype=float)[valid]
    p = np.asarray(prediction, dtype=float)[valid]
    if t.size == 0:
        return {"T": 0.0, "E": 0.0, "A": 0.0, "S": 0.0}
    d = p - t
    return {
        "T": float(t.size),
        "E": float(d.sum()),
        "A": float(np.abs(d).sum()),
        "S": float((d * d).sum()),
    }


def moments(
    truth: np.ndarray, prediction: np.ndarray, valid: np.ndarray
) -> dict[str, float]:
    """Sums needed for correlation: counts, first and second moments, cross term."""
    t = np.asarray(truth, dtype=float)[valid]
    p = np.asarray(prediction, dtype=float)[valid]
    if t.size == 0:
        return {"T": 0.0, "MX": 0.0, "MY": 0.0, "SX": 0.0, "SY": 0.0, "SXY": 0.0}
    return {
        "T": float(t.size),
        "MX": float(t.sum()),
        "MY": float(p.sum()),
        "SX": float((t * t).sum()),
        "SY": float((p * p).sum()),
        "SXY": float((t * p).sum()),
    }


#: How much of a neighbourhood has to be valid before its fractions are used.
#:
#: One is what the score would ask for if it could: a window with a single
#: scattered gap in it is a window whose mean is over an unknown subset. But a
#: radar composite is 60-70% valid once the model's own footprint is intersected
#: with it, and at one the answer is nothing at half a window and nothing at all
#: beyond -- FSS undefined on exactly the data somebody wants to verify. Three
#: fifths is a floor that admits a window most of which is real, and it is a
#: declared number rather than a tuned one.
MIN_COVERAGE = 0.6


def spatial(
    truth: np.ndarray,
    prediction: np.ndarray,
    level: float,
    half_window: int,
    valid: np.ndarray,
) -> dict[str, float]:
    """Neighbourhood fractions for FSS: ``pob pfo fbs n_valid``.

    ``FSS = 1 - sum(fbs) / sum(pob + pfo)``, so the numerator and the two
    denominators are what has to survive storage.

    A neighbourhood is used when at least :data:`MIN_COVERAGE` of it is valid on
    both sides; the fractions themselves are means over the valid part.

    All of it was the rule before, and it made FSS undefined in practice. One
    scattered missing point anywhere in a 21x21 window killed the window, so a
    field that is 68% valid -- a radar composite with speckle -- answered at
    half a window and nowhere at all beyond that. Requiring every cell is
    stricter than the score needs, and it fails hardest on exactly the data
    somebody wants to verify.
    """
    if half_window < 0:
        raise ValueError("half_window must be >= 0")

    t_bin = (np.asarray(truth, dtype=float) >= level).astype(float)
    p_bin = (np.asarray(prediction, dtype=float) >= level).astype(float)

    p_o, ok_o = window_mean(t_bin, half_window, valid, min_coverage=MIN_COVERAGE)
    p_f, ok_f = window_mean(p_bin, half_window, valid, min_coverage=MIN_COVERAGE)

    ok = ok_o & ok_f
    if not np.any(ok):
        return {"pob": 0.0, "pfo": 0.0, "fbs": 0.0, "n_valid": 0.0}

    o = p_o[ok]
    f = p_f[ok]
    return {
        "pob": float(np.sum(o * o)),
        "pfo": float(np.sum(f * f)),
        "fbs": float(np.sum((o - f) ** 2)),
        "n_valid": float(np.count_nonzero(ok)),
    }


def window_mean(
    values: np.ndarray,
    half_window: int,
    valid: np.ndarray | None = None,
    *,
    min_coverage: float = 1.0,
) -> tuple[np.ndarray, np.ndarray]:
    """Mean of ``values`` over each ``(2h+1) x (2h+1)`` window.

    Returns ``(mean, thick_enough)``.  ``mean`` is taken over the valid cells of
    the window, so a partly valid window gives the mean of the part that is
    there; ``thick_enough`` says whether at least ``min_coverage`` of the window
    was valid, which is what decides whether that mean is worth using.
    """
    k = 2 * half_window + 1
    v = np.asarray(values, dtype=float)
    if valid is None:
        w = np.ones_like(v)
    else:
        w = np.asarray(valid, dtype=float)

    num = box_sum(v * w, half_window)
    den = box_sum(w, half_window)
    mean = np.divide(num, den, out=np.zeros_like(num), where=den > 0)
    thick = den >= (k * k) * min_coverage - 1e-9
    return mean, thick


def box_sum(a: np.ndarray, half_window: int) -> np.ndarray:
    """Sum over each ``(2h+1) x (2h+1)`` window, via a 2-D prefix sum."""
    a = np.asarray(a, dtype=float)
    if a.ndim != 2:
        raise ValueError("box_sum expects a 2-D array")
    if half_window <= 0:
        return a.copy()

    h = int(half_window)
    k = 2 * h + 1
    padded = np.pad(a, h, mode="constant", constant_values=0.0)
    cum = np.cumsum(np.cumsum(padded, axis=0), axis=1)
    cum = np.pad(cum, ((1, 0), (1, 0)))
    ny, nx = a.shape
    return (
        cum[k : k + ny, k : k + nx]
        - cum[0:ny, k : k + nx]
        - cum[k : k + ny, 0:nx]
        + cum[0:ny, 0:nx]
    )


#: how much of the k axis is kept: the high-k rings are noise-dominated, so a
#: score that reads them reads mostly noise. Three quarters of the Nyquist
#: wavenumber is a declared number rather than a tuned one.
K_CAP_FRACTION = 0.75

#: a frame has to be this much valid before its RALSD is worth keeping: a nearly
#: empty field has a spectrum of its own noise, and averaging it in would drag
#: every honest score towards the same small number.
SPECTRAL_MIN_COVERAGE = 0.05


def radial_power_spectrum(field: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Radially averaged power spectrum of one field.

    Returns ``(k, P)`` over integer radial wavenumbers ``k = 1..k_max`` with
    ``k_max = 0.75 * nyquist`` of the shorter side. Each ring is averaged over
    all directions, so ``P[k-1]`` is the mean power of one scale, not one bin.
    The field's own valid mean is removed first (that is the standard
    centring, and it is what makes the DC bin mean nothing).
    """
    f = np.asarray(field, dtype=float)
    valid = np.isfinite(f)
    f = np.where(valid, f, 0.0)
    if valid.any():
        f = f - f[valid].mean()
    ny, nx = f.shape
    k_max = max(1, int(K_CAP_FRACTION * min(ny, nx) / 2))
    ky = np.fft.fftfreq(ny)[:, None] * ny
    kx = np.fft.fftfreq(nx)[None, :] * nx
    K = np.sqrt(kx**2 + ky**2)
    P = np.abs(np.fft.fft2(f)) ** 2
    kint = np.round(K).astype(int)
    ks: list[int] = []
    ps: list[float] = []
    for k in range(1, k_max + 1):
        m = kint == k
        if m.sum() >= 4:
            ks.append(k)
            ps.append(float(P[m].mean()))
    return np.array(ks), np.array(ps)


def ralsd(
    truth: np.ndarray, prediction: np.ndarray, valid: np.ndarray
) -> dict[str, float]:
    """Spectral distance of one frame pair, over the original spectrum.

    ``value = sqrt(mean_k (10 log10 P_t/P_f)^2)`` in dB over the radially
    averaged power spectra of the two fields, every integer wavenumber
    weighted equally — no band sampling, no Laplacian re-weighting (the
    per-band ratio form would cancel any common weight anyway).
    """
    t = np.asarray(truth, dtype=float)
    p = np.asarray(prediction, dtype=float)
    n_valid = float(np.count_nonzero(valid))
    total = float(valid.size)
    if total == 0 or n_valid / total < SPECTRAL_MIN_COVERAGE:
        return {"value": 0.0, "n_valid": 0.0}
    kt, pt = radial_power_spectrum(t)
    kp, pp = radial_power_spectrum(p)
    # align the two spectra onto a shared k axis, then the ratio band by band
    k = np.intersect1d(kt, kp)
    it = np.searchsorted(kt, k)
    ip = np.searchsorted(kp, k)
    pt = pt[it]
    pp = pp[ip]
    both = (pt > 0) & (pp > 0)
    if not bool(both.any()):
        return {"value": 0.0, "n_valid": 0.0}
    value = float(np.sqrt(np.mean((10 * np.log10(pt[both] / pp[both])) ** 2)))
    return {"value": value, "n_valid": n_valid}


def accumulate(
    truth: np.ndarray,
    prediction: np.ndarray,
    valid: np.ndarray,
    *,
    families: tuple[str, ...],
    levels: tuple[float, ...] = (),
    half_windows: tuple[int, ...] = (),
) -> dict:
    """Run every requested family for one frame pair.

    Returns ``{family: {quantities}}`` for the key-less families and
    ``{family: {(level, half_window): {quantities}}}`` for the keyed ones.

    The family says how it is keyed; this does not decide that per family name.
    """
    out: dict = {}
    for family in families:
        try:
            spec = FAMILY_OF[family]
        except KeyError:
            raise ValueError(f"unknown family {family!r}") from None
        if spec.needs_level and spec.needs_window:
            out[family] = {
                (float(lv), int(hw)): spatial(truth, prediction, lv, hw, valid)
                for lv in levels
                for hw in half_windows
            }
        elif spec.needs_level:
            out[family] = {
                float(lv): categorical(truth, prediction, lv, valid) for lv in levels
            }
        elif spec.name == "moments":
            m = moments(truth, prediction, valid)
            r = ralsd(truth, prediction, valid)
            m["value"] = r["value"] if r["n_valid"] > 0 else None
            out[family] = m
        else:
            out[family] = continuous(truth, prediction, valid)
    return out
