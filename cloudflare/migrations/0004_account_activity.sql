CREATE TABLE IF NOT EXISTS account_access (
  user_id TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0,
  until_ms INTEGER NOT NULL DEFAULT 0, manual INTEGER NOT NULL DEFAULT 0,
  last_login INTEGER
);
CREATE TABLE IF NOT EXISTS account_activity (
  id INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL, user_id TEXT NOT NULL,
  username TEXT NOT NULL, event TEXT NOT NULL, target TEXT NOT NULL, result TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_time ON account_activity(at_ms);
CREATE INDEX IF NOT EXISTS activity_account ON account_activity(user_id,id);
