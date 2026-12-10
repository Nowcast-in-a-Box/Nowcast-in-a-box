-- On-demand migration: the moments block gains the spectral-distance column.
-- The key-less scalar row (corr/ssim six sums) now also carries ``value``,
-- the RALSD score of the frame. ALTER TABLE cannot be wrapped in IF NOT
-- EXISTS, so the guard lives in db.py (column presence check).
ALTER TABLE q_moments ADD COLUMN value REAL;
