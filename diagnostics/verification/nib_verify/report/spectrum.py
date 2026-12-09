"""Power-spectrum panels for the spectrum view.

Rendered server-side like every other chart, and delivered inline: the curves
are the whole picture here, nothing is clickable, but keeping the SVG on the
server keeps the "the page draws nothing" rule intact. One row per subplot,
log-log axes, the observation a dashed grey reference line on every row.
"""

from __future__ import annotations

import math
from typing import Any, Sequence

from .chart import _esc

INK = "#1c2331"
MUTED = "#67728a"
GRID = "#eef1f6"
OBS = "#8a94a6"

#: one colour per forecast member, in order of appearance
MEMBER_COLORS = ("#2a6df4", "#e07b39", "#16a34a", "#8b5cf6", "#0e9fbf", "#d43f8d")


def _head(width: int, height: int, title: str | None) -> list[str]:
    return [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}" role="img" font-family="-apple-system, '
        f'Segoe UI, Roboto, sans-serif" font-size="11">',
        f'<rect width="{width}" height="{height}" fill="#ffffff"/>',
    ]
    if title:
        return [
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
            f'viewBox="0 0 {width} {height}" role="img" font-family="-apple-system, '
            f'Segoe UI, Roboto, sans-serif" font-size="11">',
            f'<rect width="{width}" height="{height}" fill="#ffffff"/>',
            f'<text x="10" y="16" font-size="12" font-weight="600" '
            f'fill="{INK}">{_esc(title)}</text>',
        ]


def _log_range(values: Sequence[float]) -> tuple[float, float]:
    """A decade-friendly (lo, hi) that contains every value."""
    lo = min(values)
    hi = max(values)
    lo = 10 ** float(int((math.log10(lo) if lo > 0 else 0)))
    hi = 10 ** float(math.ceil(math.log10(hi) if hi > 0 else 1))
    if hi / lo < 4:
        hi = hi * 10
    return lo, hi


def spectrum_svg(
    k: Sequence[float],
    subplots: Sequence[dict[str, Any]],
    *,
    width: int = 780,
    row_h: int = 120,
    title: str | None = None,
) -> str:
    """One or two panels per row: obs dashed grey, forecasts in member colours.

    ``k`` is the shared wavenumber axis; every curve is one entry of
    ``subplots[].curves`` with ``{name, kind, p}`` and ``p`` aligned to ``k``.
    One or two panels get a single tall column each; three or more share two
    columns, so a long lead list does not become one endless narrow strip.
    """
    if not k or not subplots:
        return (
            '<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" '
            'font-family="-apple-system, Segoe UI, Roboto, sans-serif" font-size="11">'
            '<text x="380" y="60" text-anchor="middle" fill="#67728a">No spectra at '
            "this time</text></svg>" % (width, 160)
        )

    k = list(k)
    kmin, kmax = k[0], k[-1]
    all_p = [p for sp in subplots for c in sp["curves"] for p in c["p"] if c["p"]]
    if not all_p:
        return failure(width)

    ylo, yhi = _log_range([p for p in all_p if p > 0])
    log_kmin, log_kmax = math.log10(kmin), math.log10(kmax)

    left, right, top0 = 52, 12, 26
    n = len(subplots)
    cols = 2 if n >= 3 else 1
    rows = (n + cols - 1) // cols
    gap = 24
    col_w = (width - left - right - gap * (cols - 1)) / cols
    label_h = 18
    # one panel alone gets room; with two columns each panel is narrower, so a
    # little less height keeps the shape of the plot reasonable.
    row_h = 210 if cols == 1 else 168
    stride = row_h + 26
    out = _head(width, top0 + rows * stride + 20, title)

    def x_at(kk: float) -> float:
        if log_kmax - log_kmin <= 0:
            return left + col_w / 2
        return left + (math.log10(kk) - log_kmin) / (log_kmax - log_kmin) * col_w

    def y_at(p: float) -> float:
        t = (
            (math.log10(p) - math.log10(ylo)) / (math.log10(yhi) - math.log10(ylo))
            if p > 0
            else 0.0
        )
        return top + row_h - label_h - 8 - t * (row_h - label_h - 20)

    color_index = 0
    seen: dict[str, str] = {}
    for i, sp in enumerate(subplots):
        col = i % cols
        row = i // cols
        x0 = left + col * (col_w + gap)
        top = top0 + row * stride
        bottom = top + row_h - label_h - 8
        # panel frame + grid
        out.append(
            f'<rect x="{x0}" y="{top}" width="{col_w}" height="{row_h - label_h - 8}" fill="#fbfcfe"/>'
        )
        out.append(
            f'<text x="{x0}" y="{top - 5}" font-weight="600" fill="{INK}">{_esc(sp["label"])}</text>'
        )
        # x ticks (decades), y ticks (decades)
        for decade in range(int(math.floor(log_kmin)), int(math.ceil(log_kmax)) + 1):
            kk = 10.0**decade
            if kmin <= kk <= kmax:
                x = x0 + (math.log10(kk) - log_kmin) / (log_kmax - log_kmin) * col_w
                out.append(
                    f'<line x1="{x:.1f}" y1="{top}" x2="{x:.1f}" y2="{bottom}" stroke="{GRID}"/>'
                )
                out.append(
                    f'<text x="{x:.1f}" y="{bottom + 12}" text-anchor="middle" fill="{MUTED}">{kk:g}</text>'
                )
        for kk in (2.0, 5.0):
            for m in range(int(math.floor(log_kmin)), int(math.ceil(log_kmax))):
                tick = kk * 10.0**m
                if kmin < tick < kmax:
                    x = (
                        x0
                        + (math.log10(tick) - log_kmin) / (log_kmax - log_kmin) * col_w
                    )
                    out.append(
                        f'<line x1="{x:.1f}" y1="{top}" x2="{x:.1f}" y2="{bottom}" stroke="{GRID}" stroke-width="0.6"/>'
                    )
        for decade in range(
            int(math.floor(math.log10(ylo))), int(math.ceil(math.log10(yhi))) + 1
        ):
            p = 10.0**decade
            if ylo <= p <= yhi:
                y = y_at(p)
                tick = f"{p:.0e}" if p >= 10000 else f"{p:g}"
                out.append(
                    f'<line x1="{x0}" y1="{y:.1f}" x2="{x0 + col_w}" y2="{y:.1f}" stroke="{GRID}"/>'
                )
                if col == 0:  # the second column shares the same y range
                    out.append(
                        f'<text x="{x0 - 4}" y="{y + 3:.1f}" text-anchor="end" fill="{MUTED}">{tick}</text>'
                    )
        # curves
        for c in sp["curves"]:
            pts = c.get("p") or []
            if not pts:
                continue
            if c.get("kind") == "obs":
                stroke, dash, width_l = OBS, "4,3", 1.4
            else:
                color = seen.get(c["name"])
                if color is None:
                    color = MEMBER_COLORS[color_index % len(MEMBER_COLORS)]
                    seen[c["name"]] = color
                    color_index += 1
                stroke, dash, width_l = color, "", 1.6
            coords = []
            for kk, pp in zip(k, pts):
                if pp is None or pp <= 0 or not (ylo <= pp <= yhi):
                    continue
                x = x0 + (math.log10(kk) - log_kmin) / (log_kmax - log_kmin) * col_w
                coords.append(f"{x:.1f},{y_at(pp):.1f}")
            if len(coords) > 1:
                out.append(
                    f'<polyline points="{" ".join(coords)}" fill="none" stroke="{stroke}" '
                    f'stroke-width="{width_l}" stroke-dasharray="{dash if dash else None}"'
                    f">{'' if dash else ''}</polyline>"
                )
        # legend row under the panel (inside its own stride slot)
        ly = bottom + 14
        x = x0
        for c in sp["curves"]:
            stroke = OBS if c.get("kind") == "obs" else seen.get(c["name"], "#888")
            out.append(
                f'<line x1="{x}" y1="{ly}" x2="{x + 14}" y2="{ly}" stroke="{stroke}" '
                f'stroke-width="1.6" stroke-dasharray="{4 if c.get("kind") == "obs" else None}"/>'
            )
            out.append(
                f'<text x="{x + 18}" y="{ly + 3}" fill="{MUTED}">{_esc(c["name"])}</text>'
            )
            x += 18 + len(str(c["name"])) * 6.2 + 10

    out.append(
        f'<text x="{left}" y="{top0 + rows * stride + 14}" fill="{MUTED}">'
        f"wavenumber k (1/{'grid'}) — power per ring, log-log</text>"
    )
    out.append("</svg>")
    return "".join(out)


def failure(width: int = 780) -> str:
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="160" '
        'font-family="-apple-system, Segoe UI, Roboto, sans-serif" font-size="11">'
        '<text x="%d" y="80" text-anchor="middle" fill="#b42318">No spectrum could '
        "be computed for this time</text></svg>" % (width, width // 2)
    )
