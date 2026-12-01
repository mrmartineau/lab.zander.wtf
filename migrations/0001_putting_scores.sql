-- Putting Greens leaderboard: one row per submitted 18-hole round.
-- holes is a JSON array of 18 putt counts; putts is their sum.
CREATE TABLE putting_scores (
  id INTEGER PRIMARY KEY,
  course TEXT NOT NULL,
  name TEXT NOT NULL,
  putts INTEGER NOT NULL,
  holes TEXT NOT NULL,
  visitor TEXT NOT NULL,
  country TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX putting_scores_board ON putting_scores (course, putts, created_at);
