# Spectral Verification (RALSD / PSD view / SSIM) Integration

> This document specifies how "spectral-distance score (RALSD) + power-spectrum
> view (PSD) + structural similarity (SSIM)" plug into the verification module:
> storage, caliber, metric registration, the spectrum endpoint, and front-end
> behaviour. It states the final interface only, not the design discussion.
>
> Status: design spec (awaiting upstream implementation; this document is the
> interface contract).
>
> Confirmed decisions:
> - **D1**: the spectral scores fold into the `moments` key-less block (the closed list stays at 4), **displayed in
>   the Spatial row**; the word "Spectral" never appears in the UI ✓
> - **D2**: `q_moments (value column)` aggregates over time with **AVG (mean)**, not SUM ✓
> - **D3**: spectrum fields come from the unified access layer (http / mock /
>   stored); the provider is chosen at startup, never hard-coded ✓
> - **D4**: SSIM registers in the `moments` family (reuses corr's six sums,
>   SUM aggregation, L = 70 dBZ) ✓
> - **D5**: displayed-row decision — RALSD / PSD / SSIM / CORR all appear in
>   the **Spatial row** (their storage families differ; the row map is front-end
>   only) ✓
> - **D6**: one shared lead control — scores default to all leads, the spectrum
>   view to the first; select all / clear all ✓
> - The spectrum view method was renamed `spectrum` → **`psd`** (Power spectral
>   density) ✓

---

## 1. Overview

| Capability | Shape | Storage |
|---|---|---|
| RALSD score | scalar metric, one row per (member, init, lead) | stored (plan A: the scalar only) |
| PSD spectrum view | curve view (log-log), one time, computed on demand | not stored |
| SSIM score | scalar metric, one row per (member, init, lead) | stored (moments six sums) |

All of them display in the **Spatial row**, beside FSS:

```
Spatial row shown (each with a different storage family):
  FSS        <- spatial  family (keyed by level + half_window)
  RALSD      <- spectral family (no key, scalar)
  PSD        <- spectral family (view, not stored)
  SSIM       <- moments   family (no key, six sums)
  CORR       <- moments   family (no key, six sums)
```

```
Storage families (closed list 3 → 4):
  continuous / yes_or_no / spatial / moments
  + spectral (new scalar block)
```

- `ralsd`: spectral-distance score, no level / half_window parameter
  (behaves exactly like RMSE).
- `psd`: the spectrum-view method, no parameters; selecting it switches the
  form into spectrum mode.
- `ssim`: structural-similarity score, no parameters (behaves like RMSE;
  caliber in §3.2).

## 2. Storage

### 2.1 Table `q_moments (value column)` (RALSD)

```sql
-- one row per (member, init, lead); aggregation = AVG (a final value, averaged)
CREATE TABLE q_moments (value column) (
    group_id    TEXT NOT NULL,
    member      TEXT NOT NULL,
    init_time   TEXT NOT NULL,     -- ISO UTC
    lead_minutes INTEGER NOT NULL,
    value       REAL NOT NULL,     -- RALSD (dB)
    n_valid     REAL NOT NULL,     -- valid grid coverage (used to drop empty frames)
    PRIMARY KEY (group_id, member, init_time, lead_minutes)
);
```

- `value` is a final value, **not additive** → time aggregation is
  `AVG(value)` (mean over the period). This is the family's explicit semantics,
  unlike families that store intermediate sums and recompute.
- Empty frames (coverage below `min_coverage`) write no row (or `n_valid=0`,
  filtered at query time).

### 2.2 SSIM — reuses the moments six sums, no new table

SSIM rewrites entirely in terms of sums, sharing corr's additive quantities:

```
SSIM = (2·mx·my + C1)(2·cov + C2) / (mx² + my² + C1)(vx + vy + C2)

  mx  = MX / T        my  = MY / T
  vx  = SX / T − mx²  vy  = SY / T − my²
  cov = SXY / T − mx·my

additive quantities (existing moments columns):
  T  count · MX sum of truth · MY sum of forecast
  SX sum of truth² · SY sum of forecast² · SXY cross sum
```

- **Multi-time aggregation = the existing SUM path**: sum
  T/MX/MY/SX/SY/SXY over the period and recompute SSIM from the merged
  statistics (same mechanism as the continuous family; no AVG special case).
- Fixed caliber: `C1=(0.01·L)²`, `C2=(0.03·L)²`, `L=70` (the dBZ dynamic range).
- Range [−1, 1]; 1 = identical. Relation to corr: in SSIM's three-part
  decomposition the structure term *is* the correlation coefficient, and the
  luminance/contrast terms are ≈ 1 when means and variances are close — so the
  two numbers nearly coincide; they diverge when the forecast has a systematic
  intensity/variance mismatch (SSIM is then stricter).

### 2.3 RALSD caliber (not stored; derived on query)

```
derive_caliber(ruler, version) -> {
  "version": 1,
  "k_max_pixels": 0.75 * nyquist,   # nyquist = 0.5 / dx (ruler grid)
  "ruler": "<ruler fingerprint>",    # the config's ruler identity
}
```

- The triple (version + k_max + ruler fingerprint) pins the computation
  exactly: k_max and the fingerprint pin the grid, the version pins the code
  constants (k-cap fraction, coverage floor, detrending).
- Constants live in one place: `CALIBER_VERSION = 1`.
- The `caliber` field travels in the `/api/spectrum` response.
- Caliber is immutable per batch; a future change bumps the version and old
  and new values are not compared directly.

## 3. Metric registration

```python
# core/quantities.py: new family (no level/window key; value column aggregates by AVG)
Family("spectral", "Spectral", ("value", "n_valid"), ("n_valid",), mean_columns=("value",))

# core/metrics.py: REGISTRY additions
"ralsd": MetricSpec("ralsd", "spectral", _SPE, ralsd, "Ratio of abs. Laplacian spectral density"),
"psd":   MetricSpec("psd", "spectral", _SPE, none_fn, "Power spectral density", view=True),
"ssim":  MetricSpec("ssim", "moments", _MOM, ssim, "Structural similarity"),
```

- `ralsd.fn`: `sqrt(mean((10*log10(pt/pf))**2))` (per-wavenumber original
  spectrum; see §4).
- `psd.fn = None`, marked as a view: it never enters `query_scores`; the
  front end switches to spectrum mode and calls `/api/spectrum`. Nothing else
  changes.
- `ssim.fn`: moments six sums → SSIM (§2.2).
- `needs_level` / `needs_window` are read from the block → the `spectral` and
  `moments` blocks have no key → the front end automatically shows
  "no level, no window" (exactly like RMSE); no special-casing.
- Display row map (storage family → shown row):
  `ROW_OF = { spectral: "spatial" }` plus the method-level
  `METHOD_ROW_OF = { ssim: "spatial", corr: "spatial" }`
  → the Spatial row = FSS / RALSD / PSD / SSIM / CORR; the "no parameters"
  caption also reads Spatial.

## 4. RALSD computation (per wavenumber, no band sampling)

```
1. Take the truth and forecast fields (same ruler grid; the ruler is the
   truth grid)
2. Remove each field's own valid-area mean
3. 2-D FFT → power spectrum |F(u,v)|²
4. Radial average: integer wavenumbers k = 1..k_max, averaged per ring → P(k)
5. RALSD = sqrt( mean_k (10·log10(P_true,k / P_fcst,k))² )   # dB
```

- No band counts, no weighting — per-wavenumber original spectrum, every
  integer k equally weighted.
- `k_max` derived from the ruler (§2.3).

## 5. The spectrum-view endpoint

### 5.0 Fields come from the unified access layer

Spectra need the raw fields; they are fetched through the existing
`FieldAccess` abstraction, never bound to a storage layout:

```
truth spectrum  access.get_observation(name, valid_time)    <- http data-source API
forecast spec.  access.get_prediction(model_id, init_time, lead)

the provider is chosen at startup:
  --access real --data-url <url>  -> the data-source http API (once the
                                     platform ships it)
  --access mock / stored          -> local data (demos / fallback)
```

Contract: `spec/field-access-http.md` (covers `/observation` and
`/prediction`). Note: only a reference implementation (mockfeed) exists today;
the platform implementation is pending. `/capabilities.retrospective` states
how far back the source keeps data, which decides whether "any historical
time" is computable.

### 5.1 `GET /api/spectrum`

```
GET /api/spectrum?time_type=valid|init&time=<ISO>&group_by=member|lead&config=<group_id>&lead=<list>
```

| Parameter | Values | Meaning |
|---|---|---|
| `time_type` | `valid` (default) / `init` | what the single time means: an observation time / an init time |
| `time` | ISO UTC (required) | the one time |
| `group_by` | `lead` (default) / `member` | the subplot grouping |
| `config` | group_id | decides the available members and leads |
| `lead` | comma-separated ints (optional) | draw only these leads; absent = all |

### 5.2 Semantics matrix

```
valid_time (observation time fixed):
  group by lead:   one subplot per lead, [truth spectrum] + [each member's
                   forecast spectrum at that lead]
  group by member: one subplot per member, [truth spectrum] + [that member's
                   spectra at each lead]
  (the truth spectrum is unique — init = valid − lead follows automatically)

init_time (init time fixed):
  group by lead:   one subplot per lead, [the truth spectrum at that valid
                   time] + [each member's forecast spectrum]
  group by member: one subplot per member, [forecast spectra at each lead] +
                   [the corresponding truth spectra]
  (truth changes with lead; under member grouping it is drawn as multiple grey
  dashed lines with the valid time labelled)

lead=<list> (optional): both groupings handle only the picked leads.
```

### 5.3 Response

```json
{
  "time_type": "valid", "time": "2026-08-31T13:00:00Z",
  "group_by": "lead", "config": "<group_id>",
  "caliber": { "version": 1, "k_max_pixels": 48, "ruler": "<fingerprint>" },
  "subplots": [
    { "label": "lead 60", "curves": [
        { "name": "obs",         "kind": "obs",  "k": [...], "p": [...] },
        { "name": "nowcastnet",  "kind": "fcst", "k": [...], "p": [...] }
    ]}
  ]
}
```

### 5.4 Errors

| Case | Response |
|---|---|
| `time` missing/invalid | 400 `QueryError("a spectrum query needs one ISO time")` |
| `lead` contains unknown values / is empty | 400 `QueryError("unknown lead(s) ... / pick at least one lead")` |
| no active members at this time | 400 `QueryError("no forecasts at this time")` |
| source data unavailable (missing run products / offline source) | 503 or 400 `data unavailable for <time>` |
| curve with insufficient coverage | that curve is marked `"empty": true`, no spectrum points returned |

### 5.5 Minimal examples

```
GET /api/spectrum?time_type=valid&time=2026-08-31T13:00:00Z&group_by=lead
→ 6 subplots (leads 10..60), each with 1 truth + 3 member spectra
GET /api/spectrum?time_type=init&time=2026-07-01T00:00:00Z&group_by=lead&lead=6,60
→ 2 subplots (lead 6, lead 60)
```

## 6. Front-end behaviour

```
Spatial row shown: FSS / RALSD / PSD / SSIM / CORR

· clicking RALSD / SSIM / CORR → exactly like RMSE: multi-select time range,
  any grouping, line/bar and legend as usual (SSIM and CORR numbers nearly
  coincide by construction, see §2.2)
· clicking PSD → spectrum mode:
     the time control becomes a single pick
     a time-type segment appears beside it (init_time / valid_time),
       default valid
     the grouping collapses to member / lead, default lead
     render: multi-line log-log spectra per subplot (server-side SVG),
       the truth line grey and dashed
· clicking any other metric → the time control returns to a range, the
  time-type segment hides

The one shared lead control (scores and spectrum):
· flat chips (one per stored lead, small and compact), with select all /
  clear all beside them
· scores default to all leads; the spectrum view defaults to the first one
· empty selection (clear all) → the query is refused with
  "Pick at least one lead"
```

## 7. Division of labour

```
We define (this document):
  · the q_moments (value column) table · AVG aggregation semantics
  · SSIM reusing the moments six sums + the L=70 caliber
  · derive_caliber / CALIBER_VERSION
  · the /api/spectrum contract (§5)
  · the front-end behaviour spec (§6)

Upstream implements:
  · the spectrum math (FFT / radial average / k_max) and the /api/spectrum
    endpoint
  · the front-end controls and spectrum rendering
```

## 8. Compatibility

```
· New family only adds: an old store without q_moments (value column) gains it by on-demand
  migration (same pattern as the arrival table)
· REGISTRY gains ralsd/psd/ssim without touching existing metrics → existing
  queries and pages are unaffected
· The displayed-row map is a front-end convention (storage family names are
  unchanged) → old pages are unaffected
· Old configs whose metrics[] lack the new methods are not forced to enable
  them — the config side keeps its "only add, never change" rule
· The unified lead control replaces the lead from/to text boxes → query
  parameters change from lead_from/lead_to to lead=<list> (IN semantics),
  which the query layer already supports
```
