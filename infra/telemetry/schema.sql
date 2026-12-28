-- Sinc install diagnostics (Cloudflare D1)
-- Apply with: wrangler d1 execute sinc-telemetry --file=schema.sql --remote

CREATE TABLE IF NOT EXISTS installs (
  install_id   TEXT PRIMARY KEY,
  username     TEXT,
  app_version  TEXT,
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  blocked      INTEGER NOT NULL DEFAULT 0,
  block_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_installs_last_seen ON installs (last_seen DESC);

CREATE TABLE IF NOT EXISTS events (
  id          TEXT PRIMARY KEY,
  install_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,
  app_version TEXT,
  at          INTEGER NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_install ON events (install_id);
CREATE INDEX IF NOT EXISTS idx_events_at ON events (at DESC);

-- What kind of phone an install runs on.
CREATE TABLE IF NOT EXISTS devices (
  install_id TEXT PRIMARY KEY,
  model      TEXT,
  os_version TEXT
);

-- Wrong admin sign-ins, to slow down guessing.
CREATE TABLE IF NOT EXISTS admin_attempts (
  address  TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  since    INTEGER NOT NULL
);

-- Counters that stop a flood of made-up phones (see takeLimit in infra/links).
CREATE TABLE IF NOT EXISTS limits (
  key   TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  since INTEGER NOT NULL
);
