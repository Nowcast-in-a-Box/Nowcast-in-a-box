-- On-demand migration: the spectral family block, applied only when a store
-- predates it. Everything here is CREATE TABLE IF NOT EXISTS, so applying it to
-- a store that already has the table is a no-op (a statement that touches
-- nothing leaves the WAL alone, which is what the chart cache's size stamp
-- relies on).
CREATE TABLE IF NOT EXISTS q_spectral (
    group_id    TEXT NOT NULL,
    member      TEXT NOT NULL,
    init_time   TEXT NOT NULL,
    valid_time  TEXT NOT NULL,
    lead_minutes INTEGER NOT NULL,
    value       REAL NOT NULL,
    n_valid     REAL NOT NULL,
    PRIMARY KEY (group_id, member, init_time, valid_time, lead_minutes)
);
CREATE INDEX IF NOT EXISTS q_spectral_group ON q_spectral (group_id, member, init_time, lead_minutes);
