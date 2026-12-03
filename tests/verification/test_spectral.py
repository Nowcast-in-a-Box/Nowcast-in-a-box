"""The spectral family: RALSD over the original spectrum, stored as one score.

The stored number is final, not additive — a period answer is the mean of the
frame scores, so the family aggregates by AVG where every other family sums.
The power spectrum itself is a view: recomputed from the provider on demand,
never stored.
"""

from __future__ import annotations

import numpy as np
import pytest

from nib_verify.core import quantities as Q
from nib_verify.core.metrics import spec_for
from nib_verify.query.service import QueryError, query_scores
from nib_verify.query.spectrum import spectrum_payload
from nib_verify.store.db import Store

from .conftest import make_access, make_config


def test_radial_power_spectrum_has_k_max_capped():
    field = np.zeros((32, 40))
    k, p = Q.radial_power_spectrum(field)
    assert len(k) == len(p) > 0
    assert int(k[-1]) == int(0.75 * 32 / 2)  # shorter side, three quarters


def test_ralsd_is_zero_for_identical_fields():
    field = np.random.default_rng(1).normal(size=(32, 32)) + 100.0
    got = Q.ralsd(field, field.copy(), np.ones((32, 32), dtype=bool))
    assert got["value"] == pytest.approx(0.0, abs=1e-9)
    assert got["n_valid"] == 32 * 32


def test_ralsd_is_positive_for_different_fields():
    rng = np.random.default_rng(2)
    truth = rng.normal(size=(32, 32)) + 100.0
    forecast = rng.normal(size=(32, 32)) + 90.0
    got = Q.ralsd(truth, forecast, np.ones((32, 32), dtype=bool))
    assert got["value"] > 0.0


def test_ralsd_drops_nearly_empty_frames():
    truth = np.zeros((16, 16))
    forecast = np.zeros((16, 16))
    valid = np.zeros((16, 16), dtype=bool)
    valid[:3, :3] = True  # 9/256 = 3.5%, under the 5 % floor
    got = Q.ralsd(truth, forecast, valid)
    assert got["n_valid"] == 0.0


def test_spectral_spec_is_paramless():
    spec = spec_for("ralsd")
    assert spec.family == "spectral"
    assert not spec.needs_level and not spec.needs_window
    assert spec_for("spectrum").view is True


def test_query_aggregates_spectral_by_mean():
    s = Store(":memory:")
    base = {
        "group_id": "g1",
        "member": "m1",
        "valid_time": "2026-01-01T01:00:00Z",
        "lead_minutes": 60,
    }
    s.upsert("spectral", {**base, "init_time": "2026-01-01T00:00:00Z"},
             {"value": 3.0, "n_valid": 100.0})
    s.upsert("spectral", {**base, "init_time": "2026-01-01T01:00:00Z"},
             {"value": 5.0, "n_valid": 120.0})
    s.commit()
    rows = query_scores(s, None, method="ralsd", s={"group_id": "g1"})["records"]
    assert rows[0]["value"] == pytest.approx(4.0)  # mean, not sum
    assert rows[0]["n_valid"] == pytest.approx(220.0)  # samples still sum


def test_spectrum_is_a_view_not_a_metric():
    s = Store(":memory:")
    with pytest.raises(QueryError):
        query_scores(s, None, method="spectrum", s={"group_id": "g1"})


def test_spectrum_payload_builds_subplots():
    cfg = make_config()
    payload = spectrum_payload(
        make_access(),
        cfg,
        time_type="valid",
        time="2026-01-01T00:00:00Z",
        group_by="lead",
    )
    assert payload["group_by"] == "lead"
    assert payload["caliber"]["version"] >= 1
    assert payload["k"]
    sub = payload["subplots"][0]
    assert any(c["kind"] == "obs" for c in sub["curves"])
    assert any(c["kind"] == "fcst" for c in sub["curves"])
