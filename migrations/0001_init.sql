-- TRAP 300 Cloudflare D1 Schema (SQLite)
-- Supports user accounts, revocable sessions, server-authoritative daily playtime metering,
-- deterministic replay leaderboard records, Paddle MoR subscriptions, and security audit logs.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'player',     -- 'player' | 'pro' | 'master'
  sub_status TEXT NOT NULL DEFAULT 'free', -- 'free' | 'active' | 'past_due' | 'canceled' | 'lifetime'
  sub_plan TEXT,                           -- 'pro_monthly' | 'pro_annual' | 'founder_forever'
  sub_provider_id TEXT,                    -- Paddle customer/subscription ID
  sub_current_period_end INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,                     -- SHA-256 hex hash of random 256-bit cookie token
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- Hot metering table: composite PK ONLY (no secondary indexes => 1 D1 row write per heartbeat!)
CREATE TABLE IF NOT EXISTS daily_playtime (
  subject_id TEXT NOT NULL,                -- 'u:<user_id>' or 'g:<guest_id>'
  utc_day TEXT NOT NULL,                   -- 'YYYY-MM-DD'
  seconds_used INTEGER NOT NULL DEFAULT 0,
  active_run_id TEXT,
  last_heartbeat_at INTEGER,
  PRIMARY KEY (subject_id, utc_day)
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  vehicle_id TEXT NOT NULL,
  biome_id TEXT NOT NULL,
  tier_id INTEGER NOT NULL,
  mode TEXT NOT NULL,
  seed INTEGER NOT NULL,
  sim_version TEXT NOT NULL,
  verdict TEXT NOT NULL,
  radar_kmh REAL,
  impact_energy_j REAL,
  stop_margin_m REAL,
  is_ranked INTEGER NOT NULL DEFAULT 1,    -- 0 when Master sandbox overrides are active
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_leaderboard ON runs(sim_version, tier_id, mode, is_ranked, radar_kmh DESC);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL,
  actor TEXT,
  ip_hash TEXT,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_event_time ON audit_log(event, created_at DESC);
