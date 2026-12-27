-- Sinc online: accounts, their saved data, and shared playlists (Cloudflare D1)
-- Apply with: npx wrangler d1 execute sinc-online --file=schema.sql --remote

CREATE TABLE IF NOT EXISTS accounts (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL,
  username_key  TEXT NOT NULL UNIQUE,
  salt          TEXT NOT NULL,
  verifier      TEXT NOT NULL,
  recovery_hash TEXT NOT NULL,
  -- Only set once the owner has typed the code sent to it.
  email         TEXT,
  created_at    INTEGER NOT NULL,
  last_seen     INTEGER NOT NULL,
  blocked       INTEGER NOT NULL DEFAULT 0,
  block_reason  TEXT
);
CREATE INDEX IF NOT EXISTS idx_accounts_last_seen ON accounts (last_seen DESC);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  install_id TEXT,
  created_at INTEGER NOT NULL,
  last_used  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions (account_id);

-- Codes sent by email: to confirm an address, or to set a new password.
CREATE TABLE IF NOT EXISTS email_codes (
  account_id TEXT NOT NULL,
  purpose    TEXT NOT NULL,
  email      TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  expires    INTEGER NOT NULL,
  tries      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, purpose)
);

-- One row per saved thing (a playlist, the likes...). A deleted one keeps its
-- row without a body, so other phones learn about it.
CREATE TABLE IF NOT EXISTS docs (
  account_id TEXT NOT NULL,
  key        TEXT NOT NULL,
  rev        INTEGER NOT NULL,
  body       TEXT,
  bytes      INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, key)
);

CREATE TABLE IF NOT EXISTS links (
  id          TEXT PRIMARY KEY,
  key_hash    TEXT NOT NULL,
  account_id  TEXT,
  install_id  TEXT,
  name        TEXT NOT NULL,
  track_count INTEGER NOT NULL,
  body        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_links_account ON links (account_id);
CREATE INDEX IF NOT EXISTS idx_links_updated ON links (updated_at DESC);

-- Counters that slow down guessing and flooding.
CREATE TABLE IF NOT EXISTS limits (
  key   TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  since INTEGER NOT NULL
);

-- Who may open the dashboard from the app. Only changed by hand, see README.md.
CREATE TABLE IF NOT EXISTS admins (
  account_id TEXT PRIMARY KEY,
  since      INTEGER NOT NULL
);

-- One-time passes from the app into the dashboard.
CREATE TABLE IF NOT EXISTS admin_tickets (
  ticket_hash TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL,
  expires     INTEGER NOT NULL
);
