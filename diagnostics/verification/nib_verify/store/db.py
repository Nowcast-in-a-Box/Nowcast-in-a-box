"""Storage for additive quantities and task state.

A single SQLite file.  It holds sums and counts only — see ``schema.sql`` for
the rules this design depends on.  Everything the query layer needs is a
``GROUP BY`` plus a ``SUM``; nothing here knows what a "CSI" is.
"""

from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from ..core.quantities import FAMILIES, FAMILY_OF

ARRIVAL_PATH = Path(__file__).with_name("schema-arrival.sql")
SCHEMA_PATH = Path(__file__).with_name("schema.sql")
RALSD_PATH = Path(__file__).with_name("schema-ralsd.sql")

UTC = timezone.utc

#: what a run record joins its log lines with, and only that
NEWLINE = "\n"

TASK_STATES = ("pending", "running", "done", "skipped", "failed", "unavailable")

#: non-value columns, per family, in key order. Read off the family itself, so
#: the store cannot disagree with what was written into it.
KEY_COLUMNS: dict[str, tuple[str, ...]] = {f.name: f.key_columns for f in FAMILIES}

#: additive columns, per family — the only things ever summed
VALUE_COLUMNS: dict[str, tuple[str, ...]] = {f.name: f.columns for f in FAMILIES}

TABLE_OF: dict[str, str] = {f.name: f.table for f in FAMILIES}

#: the counts a run record keeps from the pass that produced it
RUN_FIELDS = ("total", "ran", "skipped", "unavailable", "failed", "obs_missing")

#: columns that may appear in a WHERE clause
FILTERABLE = frozenset(
    {
        "group_id",
        "member",
        "init_time",
        "valid_time",
        "lead_minutes",
        "level",
        "half_window",
        "state",
    }
)

#: columns that may appear in a GROUP BY
GROUPABLE = frozenset(
    {
        "group_id",
        "member",
        "init_time",
        "valid_time",
        "lead_minutes",
        "level",
        "half_window",
    }
)

#: Dimensions that are not columns but are a function of one.
#:
#: ``hour`` is the hour the run *started*, taken off ``init_time``. Off
#: ``valid_time`` it would be a different quantity wearing the same name -- two
#: runs at the same starting hour but different leads land on different valid
#: hours -- and the question this one answers is "does the 06Z cycle forecast
#: better than the 12Z one". ``valid_time`` is a column, so anyone who wants the
#: other question can ask for it directly.
#:
#: Kept here rather than computed in Python because grouping is the database's
#: job: pulling the rows back to bucket them would be the one read path this
#: store does not have.
DERIVED = {
    "hour": "CAST(substr(init_time, 12, 2) AS INTEGER)",
}

#: everything a caller may name in an expansion
EXPANDABLE = GROUPABLE | frozenset(DERIVED)


def _selected(name: str) -> str:
    """A dimension as something SELECT and GROUP BY both accept."""
    return f"{DERIVED[name]} AS {name}" if name in DERIVED else name


def _agg(column: str, family: str) -> str:
    """Aggregate one value column: AVG for the final-value families, SUM else."""
    spec = FAMILY_OF.get(family)
    if spec is not None and column in spec.mean_columns:
        return f"AVG({column})"
    return f"SUM({column})"


@dataclass(frozen=True)
class Between:
    """Inclusive range filter, so a two-element list is never ambiguous."""

    lo: Any
    hi: Any


def iso_utc(t: datetime) -> str:
    """Fixed-width UTC stamp — safe to compare as a string."""
    if t.tzinfo is None:
        t = t.replace(tzinfo=UTC)
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class Store:
    """Thin, explicit wrapper over the SQLite file."""

    def __init__(self, path: str | Path = ":memory:") -> None:
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(self.path)
        # The default page cache is 2 MB, which is nothing beside a multi-gigabyte
        # store, and mmap lets reads come out of the page cache instead of read(2).
        self.conn.execute("PRAGMA cache_size=-65536")  # 64 MB
        self.conn.execute("PRAGMA mmap_size=1073741824")  # 1 GB
        self.conn.row_factory = sqlite3.Row
        self._batch = 0
        self._refuse_an_older_layout()
        # DDL on every open, not just the first, is not free: creating the indexes is a
        # no-op when they exist but the statement still dirties the WAL, and the WAL's
        # size is what the chart cache uses to tell whether the data moved. Run it when
        # there is no schema yet, and leave an existing store alone.
        if not self.conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='task'"
        ).fetchone():
            self.conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
        # Tables added after a store already exists are applied one by one and
        # only when absent: a store written before `arrival` existed has to gain
        # it, and a store that has it must not be touched on every open.
        if not self.conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='arrival'"
        ).fetchone():
            self.conn.executescript(ARRIVAL_PATH.read_text(encoding="utf-8"))
        # same idea for the spectral block: a store written before RALSD existed
        # has to gain q_spectral, and a store that has it must not be touched.
        if not self.conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='q_spectral'"
        ).fetchone():
            self.conn.executescript(RALSD_PATH.read_text(encoding="utf-8"))
        self.commit()

    def _refuse_an_older_layout(self) -> None:
        """Say so if this file was written when the families had other names.

        The tables are named after the families, so a store from before the
        names were unified has data under names nothing reads any more. Creating
        the new tables alongside the old ones would leave a store that answers
        every query with a gap — which reads as "no data", not as "wrong file".
        """
        known = set(TABLE_OF.values())
        rows = self.conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'q\\_%' ESCAPE '\\'"
        ).fetchall()
        stale = sorted(r["name"] for r in rows if r["name"] not in known)
        if stale:
            raise ValueError(
                f"{self.path} was written by an older version: it holds "
                f"{', '.join(stale)}, and the quantities now live in "
                f"{', '.join(sorted(known))}. Rebuild the workspace — nothing "
                "here can be carried over, because the names are the keys."
            )

    # -- lifecycle ------------------------------------------------------
    def close(self) -> None:
        self.conn.close()

    def __enter__(self) -> "Store":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    # -- writes ---------------------------------------------------------
    def upsert(
        self, family: str, key: Mapping[str, Any], values: Mapping[str, Any]
    ) -> None:
        """Insert or overwrite one quantity row.

        Overwrite, not append: recomputing a period must be idempotent.
        """
        columns = list(KEY_COLUMNS[family]) + list(VALUE_COLUMNS[family])
        placeholders = ", ".join("?" for _ in columns)
        params = [_coerce(key.get(c, values.get(c))) for c in columns]
        sql = (
            f"INSERT OR REPLACE INTO {TABLE_OF[family]} "
            f"({', '.join(columns)}) VALUES ({placeholders})"
        )
        self.conn.execute(sql, params)

    def upsert_many(self, family: str, rows: Iterable[tuple[Mapping, Mapping]]) -> int:
        n = 0
        for key, values in rows:
            self.upsert(family, key, values)
            n += 1
        self.commit()
        return n

    def commit(self) -> None:
        # Inside a ``batch`` the caller commits once at the end; every frame of
        # a long pass is a write, and a commit per frame is a fsync per frame.
        if not self._batch:
            self.conn.commit()

    @contextmanager
    def batch(self):
        """Defer every commit until the block ends.

        A run writes one row per family per frame and updates the task state
        twice per frame — a commit each would make a long pass spend most of
        its time on fsync. Inside this block commits are no-ops; the single
        real commit happens on exit.

        Trade-off: the per-frame commit is also the crash checkpoint — a
        process that dies mid-run loses at most the frame it was on. Batching
        trades that granularity for speed, so it belongs to re-runnable bulk
        backfills, not to the live runner.
        """
        self._batch += 1
        try:
            yield
        finally:
            self._batch -= 1
            self.commit()

    # -- existence ------------------------------------------------------
    def has(self, family: str, key: Mapping[str, Any]) -> bool:
        cols = KEY_COLUMNS[family]
        where = " AND ".join(f"{c} = ?" for c in cols)
        sql = f"SELECT 1 FROM {TABLE_OF[family]} WHERE {where} LIMIT 1"
        row = self.conn.execute(sql, [_coerce(key.get(c)) for c in cols]).fetchone()
        return row is not None

    def has_frame(
        self, group_id: str, member: str, init_time: str, lead_minutes: int, family: str
    ) -> bool:
        """True when any row exists for this frame in ``family``."""
        key = {
            "group_id": group_id,
            "member": member,
            "init_time": init_time,
            "lead_minutes": lead_minutes,
        }
        cols = [c for c in KEY_COLUMNS[family] if c in key]
        where = " AND ".join(f"{c} = ?" for c in cols)
        sql = f"SELECT 1 FROM {TABLE_OF[family]} WHERE {where} LIMIT 1"
        row = self.conn.execute(sql, [_coerce(key[c]) for c in cols]).fetchone()
        return row is not None

    # -- task state -----------------------------------------------------
    def set_task_state(
        self,
        group_id: str,
        member: str,
        init_time: str,
        lead_minutes: int,
        state: str,
        detail: str | None = None,
    ) -> None:
        if state not in TASK_STATES:
            raise ValueError(f"unknown task state {state!r}")
        self.conn.execute(
            "INSERT OR REPLACE INTO task "
            "(group_id, member, init_time, lead_minutes, state, detail, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                group_id,
                member,
                init_time,
                int(lead_minutes),
                state,
                detail,
                iso_utc(datetime.now(UTC)),
            ),
        )
        self.commit()

    def task_state(
        self, group_id: str, member: str, init_time: str, lead_minutes: int
    ) -> str | None:
        row = self.conn.execute(
            "SELECT state FROM task WHERE group_id = ? AND member = ? "
            "AND init_time = ? AND lead_minutes = ?",
            (group_id, member, init_time, int(lead_minutes)),
        ).fetchone()
        return row["state"] if row else None

    def tasks(self, group_id: str, states: Sequence[str] | None = None) -> list[dict]:
        sql = "SELECT * FROM task WHERE group_id = ?"
        params: list[Any] = [group_id]
        if states:
            sql += f" AND state IN ({', '.join('?' for _ in states)})"
            params.extend(states)
        sql += " ORDER BY init_time, member, lead_minutes"
        return [dict(r) for r in self.conn.execute(sql, params)]

    # -- run records ----------------------------------------------------
    def record_run(
        self,
        group_id: str,
        *,
        started_at: str,
        finished_at: str,
        seconds: float,
        stats: Mapping[str, Any],
        messages: Sequence[str] = (),
    ) -> None:
        """Write down that a pass happened, and how it went.

        Recomputed passes are separate events, not overwrites: "I ran it again
        and it still failed" is a different fact from "it failed", and the one
        worth knowing is often the second one.  So this appends, and two passes
        in the same second stay two rows.
        """
        values = [int(stats.get(k) or 0) for k in RUN_FIELDS]
        self.conn.execute(
            "INSERT INTO run_record (group_id, started_at, finished_at,"
            " seconds, " + ", ".join(RUN_FIELDS) + ", messages)"
            " VALUES (?, ?, ?, ?, " + ", ".join("?" * (len(RUN_FIELDS) + 1)) + ")",
            (
                group_id,
                started_at,
                finished_at,
                float(seconds),
                *values,
                NEWLINE.join(messages),
            ),
        )
        self.commit()

    def run_history(self, group_id: str, *, limit: int = 10) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM run_record WHERE group_id = ?"
            " ORDER BY started_at DESC, rowid DESC LIMIT ?",
            (group_id, max(1, int(limit))),
        ).fetchall()
        out = []
        for row in rows:
            item = dict(row)
            item["messages"] = [
                line for line in (item.get("messages") or "").split(NEWLINE) if line
            ]
            out.append(item)
        return out

    def task_counts(self, group_id: str) -> dict[str, int]:
        rows = self.conn.execute(
            "SELECT state, COUNT(*) AS n FROM task WHERE group_id = ? GROUP BY state",
            (group_id,),
        ).fetchall()
        return {r["state"]: int(r["n"]) for r in rows}

    # -- arrivals ------------------------------------------------------
    def mark_arrival(
        self, *, valid_time: str, dataset: str, kind: str, state: str, checked_at: str
    ) -> None:
        """One frame of one dataset: arrived or missing, as of ``checked_at``."""
        self.conn.execute(
            "INSERT INTO arrival (valid_time, dataset, kind, state, checked_at)"
            " VALUES (?, ?, ?, ?, ?)"
            " ON CONFLICT(valid_time, dataset) DO UPDATE SET"
            " state = excluded.state, checked_at = excluded.checked_at",
            (valid_time, dataset, kind, state, checked_at),
        )

    def arrivals(self, dataset: str, *, start: str, stop: str) -> list[dict]:
        rows = self.conn.execute(
            "SELECT valid_time, kind, state, checked_at FROM arrival"
            " WHERE dataset = ? AND valid_time >= ? AND valid_time < ?"
            " ORDER BY valid_time",
            (dataset, start, stop),
        ).fetchall()
        return [dict(r) for r in rows]

    def arrival_counts(self, dataset: str, *, start: str, stop: str) -> dict[str, int]:
        rows = self.conn.execute(
            "SELECT state, COUNT(*) AS n FROM arrival"
            " WHERE dataset = ? AND valid_time >= ? AND valid_time < ? GROUP BY state",
            (dataset, start, stop),
        ).fetchall()
        return {r["state"]: int(r["n"]) for r in rows}

    def arrival_checked_at(self) -> str | None:
        row = self.conn.execute("SELECT max(checked_at) FROM arrival").fetchone()
        return str(row[0]) if row and row[0] else None

    # -- observation gaps ----------------------------------------------
    def mark_obs_gap(self, group_id: str, obs_name: str, valid_time: str) -> None:
        self.conn.execute(
            "INSERT OR IGNORE INTO obs_gap (group_id, obs_name, valid_time) VALUES (?, ?, ?)",
            (group_id, obs_name, valid_time),
        )

    def obs_gaps(self, group_id: str) -> list[str]:
        rows = self.conn.execute(
            "SELECT DISTINCT valid_time FROM obs_gap WHERE group_id = ? ORDER BY valid_time",
            (group_id,),
        ).fetchall()
        return [r["valid_time"] for r in rows]

    def task_axes(
        self,
        group_id: str,
        *,
        window: Mapping[str, Any] | None = None,
    ) -> tuple[list[str], list[int]]:
        """Every init time and lead the plan contains, answered or not.

        The axes of a grid have to come from what was *asked for*, not from what
        came back. Built from the results, an init time that produced nothing
        does not leave a hole in the chart -- it leaves nothing, and the chart
        closes the gap up and reads as complete. That is the failure this method
        exists to prevent: the missing run is exactly what the reader is looking
        for.

        ``window`` is the same filter the results went through, so a plan from
        another month cannot stretch this chart back to include it. Passing the
        filter through rather than widening and hoping is what keeps the axes
        and the cells describing one query.
        """
        clauses, params = ["group_id = ?"], [group_id]
        for column in ("init_time", "lead_minutes"):
            bounds = (window or {}).get(column)
            if isinstance(bounds, Between):
                clauses.append(f"{column} BETWEEN ? AND ?")
                params.extend([_coerce(bounds.lo), _coerce(bounds.hi)])
        sql = "SELECT DISTINCT init_time, lead_minutes FROM task WHERE " + " AND ".join(
            clauses
        )
        rows = self.conn.execute(sql, params).fetchall()
        return (
            sorted({r["init_time"] for r in rows}),
            sorted({int(r["lead_minutes"]) for r in rows}),
        )

    # -- reads ----------------------------------------------------------
    def sum_rows(
        self,
        family: str,
        *,
        filters: Mapping[str, Any] | None = None,
        group_by: Sequence[str] = (),
    ) -> list[dict]:
        """``SELECT group_by, SUM(values) ... GROUP BY group_by``.

        This is the only read path.  A sub-selection is always a sum over a
        subset of rows, because every row carries the full dimension tuple.
        """
        cols = list(group_by)
        for c in cols:
            if c not in EXPANDABLE:
                raise ValueError(f"cannot group by {c!r}")
        values = list(VALUE_COLUMNS[family])

        select = ", ".join(
            [_selected(c) for c in cols]
            + [f"{_agg(v, family)} AS {v}" for v in values]
        )
        sql = f"SELECT {select} FROM {TABLE_OF[family]}"
        where, params = _build_where(filters or {})
        if where:
            sql += f" WHERE {where}"
        if cols:
            sql += f" GROUP BY {', '.join(cols)}"
            sql += f" ORDER BY {', '.join(cols)}"

        out = []
        for row in self.conn.execute(sql, params):
            rec = {k: row[k] for k in cols}
            for v in values:
                rec[v] = float(row[v]) if row[v] is not None else 0.0
            out.append(rec)
        return out

    def count_rows(
        self, family: str, *, filters: Mapping[str, Any] | None = None
    ) -> int:
        sql = f"SELECT COUNT(*) AS n FROM {TABLE_OF[family]}"
        where, params = _build_where(filters or {})
        if where:
            sql += f" WHERE {where}"
        return int(self.conn.execute(sql, params).fetchone()["n"])

    def families_present(self, group_id: str) -> list[str]:
        found = []
        for family, table in TABLE_OF.items():
            n = self.conn.execute(
                f"SELECT COUNT(*) AS n FROM {table} WHERE group_id = ?", (group_id,)
            ).fetchone()["n"]
            if n:
                found.append(family)
        return found

    def delete_group(self, group_id: str) -> dict[str, int]:
        """Remove every trace of one config, and nothing else.

        Deleting the whole store file would take every other config's numbers
        with it, so this is scoped by ``group_id``.
        """
        removed: dict[str, int] = {}
        for family, table in TABLE_OF.items():
            cur = self.conn.execute(
                f"DELETE FROM {table} WHERE group_id = ?", (group_id,)
            )
            if cur.rowcount:
                removed[family] = cur.rowcount
        for table in ("task", "obs_gap"):
            cur = self.conn.execute(
                f"DELETE FROM {table} WHERE group_id = ?", (group_id,)
            )
            if cur.rowcount:
                removed[table] = cur.rowcount
        self.commit()
        return removed


# ----------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------
def _build_where(filters: Mapping[str, Any]) -> tuple[str, list[Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    for column, want in filters.items():
        if column not in FILTERABLE:
            raise ValueError(f"cannot filter on {column!r}")
        if want is None:
            continue
        if isinstance(want, Between):
            clauses.append(f"{column} BETWEEN ? AND ?")
            params.extend([_coerce(want.lo), _coerce(want.hi)])
        elif isinstance(want, (list, tuple, set, frozenset)):
            items = list(want)
            if not items:
                clauses.append("0 = 1")
                continue
            clauses.append(f"{column} IN ({', '.join('?' for _ in items)})")
            params.extend(_coerce(x) for x in items)
        else:
            clauses.append(f"{column} = ?")
            params.append(_coerce(want))
    return " AND ".join(clauses), params


def _coerce(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, datetime):
        return iso_utc(value)
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (int, float, str)):
        return value
    return str(value)
