-- Rules version of each round, so rounds under different rules rank apart.
-- 1: putting only, the ball starting on the green (par 36).
-- 2: a pitch from off the green, then putting out (par 54).
ALTER TABLE putting_scores ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
DROP INDEX putting_scores_board;
CREATE INDEX putting_scores_board ON putting_scores (course, version, putts, created_at);
