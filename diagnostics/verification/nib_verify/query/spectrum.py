"""Power-spectrum payloads for the spectrum view.

Built on demand from the field provider — nothing here is stored, because a
spectrum is a picture, not a number: the stored number is RALSD, the curve is
recomputed whenever somebody asks for it. The provider is the unified access
layer (http when the platform serves fields, mock or replay for demos), so the
endpoint never learns where the fields came from.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Sequence

from ..access.base import FieldAccess, FieldUnavailable
from ..config.schema import VerificationConfig
from ..core.quantities import radial_power_spectrum
from ..core.regrid import align_pair, target_coords

UTC = timezone.utc

#: bumps when any number a stored RALSD depends on changes meaning
CALIBER_VERSION = 1


def derive_caliber(cfg: VerificationConfig, k_max_pixels: int) -> dict[str, Any]:
    """The numbers a RALSD at this ruler means, for the response to carry.

    Nothing here is stored per frame: the caliber is a pure function of the
    ruler and the code constants, so the query derives it on the way out and
    the reader can see exactly what any RALSD next to it was computed with.
    """
    # k_max and the ruler fingerprint pin the grid, and the version pins the
    # code constants (k-cap fraction, coverage floor, detrending) — together
    # the three name exactly what any stored RALSD was computed with.
    return {
        "version": CALIBER_VERSION,
        "k_max_pixels": int(k_max_pixels),
        "ruler": cfg.ruler.fingerprint or "",
    }


class SpectrumError(ValueError):
    """A spectrum query that cannot be answered as asked."""


def _parse_time(text: str | None) -> datetime:
    if not text:
        raise SpectrumError("a spectrum query needs one ISO time")
    try:
        t = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise SpectrumError(f"not an ISO time: {text!r}") from None
    if t.tzinfo is None:
        raise SpectrumError("time must carry a timezone (a trailing Z is fine)")
    return t.astimezone(UTC)


def spectrum_payload(
    access: FieldAccess,
    cfg: VerificationConfig,
    *,
    time_type: str,
    time: str,
    group_by: str,
    leads: Sequence[int] | None = None,
) -> dict[str, Any]:
    """One time, one grouping: subplots of radially averaged power spectra.

    ``leads`` narrows the frame set to the leads asked for; None means every
    lead the config declares.
    """
    if time_type not in ("valid", "init"):
        raise SpectrumError(f"time_type must be 'valid' or 'init', got {time_type!r}")
    if group_by not in ("member", "lead"):
        raise SpectrumError(f"group_by must be 'member' or 'lead', got {group_by!r}")

    t = _parse_time(time)
    members = [m.name for m in cfg.members if m.active_on(t.date())]
    all_leads = sorted({int(lead) for m in cfg.members for lead in m.leads})
    if leads is None:
        leads = all_leads
    else:
        unknown = sorted(set(int(x) for x in leads) - set(all_leads))
        if unknown:
            raise SpectrumError(f"unknown lead(s) {unknown}; available: {all_leads}")
        leads = sorted(set(int(x) for x in leads))
        if not leads:
            raise SpectrumError("pick at least one lead")
    if not members:
        raise SpectrumError("no active members for this time")

    target = target_coords(cfg.ruler.extent, cfg.ruler.resolution, cfg.ruler.crs)

    obs_cache: dict[str, Any] = {}

    def spectrum(field) -> tuple[list[float], list[float]]:
        k, p = radial_power_spectrum(field)
        return [float(x) for x in k], [float(x) for x in p]

    def obs_at(valid_time: datetime) -> dict | None:
        key = valid_time.isoformat()
        if key in obs_cache:
            return obs_cache[key]
        try:
            obs = access.get_observation(cfg.ruler.ground_truth, valid_time)
        except FieldUnavailable:
            obs_cache[key] = None
            return None
        obs_cache[key] = obs
        return obs

    def forecast(member: str, init: datetime, lead: int) -> dict | None:
        try:
            pred = access.get_prediction(member, init, lead)
        except FieldUnavailable:
            return None
        return pred

    subplots: list[dict[str, Any]] = []
    k_ref: list[float] | None = None

    def add_curve(subplot: dict, *, name: str, kind: str, field, valid_time) -> None:
        nonlocal k_ref
        if field is None:
            subplot["curves"].append(
                {"name": name, "kind": kind, "k": [], "p": [], "empty": True}
            )
            return
        try:
            aligned, _, _ = align_pair(field, field, target)
            k, p = spectrum(aligned)
        except Exception:
            subplot["curves"].append(
                {"name": name, "kind": kind, "k": [], "p": [], "empty": True}
            )
            return
        if k_ref is None:
            k_ref = k
        subplot["curves"].append(
            {
                "name": name,
                "kind": kind,
                "k": k,
                "p": p,
                "empty": False,
                "valid": valid_time.isoformat(),
            }
        )

    if group_by == "lead":
        for lead in leads:
            init = t - timedelta(minutes=lead) if time_type == "valid" else t
            valid = t if time_type == "valid" else t + timedelta(minutes=lead)
            subplot = {"label": f"lead {lead}", "curves": []}
            add_curve(
                subplot, name="obs", kind="obs", field=obs_at(valid), valid_time=valid
            )
            for member in members:
                fc = forecast(member, init, lead)
                add_curve(subplot, name=member, kind="fcst", field=fc, valid_time=valid)
            subplots.append(subplot)
    else:
        for member in members:
            subplot = {"label": member, "curves": []}
            for lead in leads:
                init = t - timedelta(minutes=lead) if time_type == "valid" else t
                valid = t if time_type == "valid" else t + timedelta(minutes=lead)
                fc = forecast(member, init, lead)
                add_curve(
                    subplot,
                    name=f"{member} +{lead}",
                    kind="fcst",
                    field=fc,
                    valid_time=valid,
                )
                obs = obs_at(valid)
                add_curve(
                    subplot,
                    name=f"obs@{valid.strftime('%H%M')}",
                    kind="obs",
                    field=obs,
                    valid_time=valid,
                )
            subplots.append(subplot)

    k = k_ref or []
    caliber = derive_caliber(cfg, int((k[-1] if k else 0)))
    return {
        "time_type": time_type,
        "time": t.isoformat(),
        "group_by": group_by,
        "config": cfg.group_id,
        "caliber": caliber,
        "k": k,
        "subplots": subplots,
    }
