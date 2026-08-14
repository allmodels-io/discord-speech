CREATE TABLE guild_credentials (
  guild_id TEXT PRIMARY KEY,
  encrypted_api_key TEXT NOT NULL,
  configured_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE pending_setups (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (guild_id, user_id)
);

CREATE INDEX pending_setups_expiry_idx ON pending_setups (expires_at);

CREATE TABLE transcription_jobs (
  message_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 1,
  chunks_sent INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX transcription_jobs_updated_idx ON transcription_jobs (updated_at);

CREATE TABLE runtime_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
