import type { ClaimedJob, PendingSetup } from "./types.js";

const SETUP_TTL_MS = 5 * 60_000;
const JOB_LEASE_MS = 3 * 60_000;

export async function savePendingSetup(
  db: D1Database,
  guildId: string,
  userId: string,
  email: string,
): Promise<PendingSetup> {
  const now = Date.now();
  const pending: PendingSetup = {
    id: crypto.randomUUID(),
    guildId,
    userId,
    email,
    expiresAt: now + SETUP_TTL_MS,
  };
  await db.prepare(
    `INSERT INTO pending_setups (id, guild_id, user_id, email, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (guild_id, user_id) DO UPDATE SET
       id = excluded.id,
       email = excluded.email,
       expires_at = excluded.expires_at,
       created_at = excluded.created_at`,
  ).bind(pending.id, guildId, userId, email, pending.expiresAt, now).run();
  return pending;
}

export async function getPendingSetup(db: D1Database, id: string): Promise<PendingSetup | null> {
  const row = await db.prepare(
    `SELECT id, guild_id, user_id, email, expires_at
     FROM pending_setups WHERE id = ? AND expires_at > ?`,
  ).bind(id, Date.now()).first<{
    id: string;
    guild_id: string;
    user_id: string;
    email: string;
    expires_at: number;
  }>();
  return row ? {
    id: row.id,
    guildId: row.guild_id,
    userId: row.user_id,
    email: row.email,
    expiresAt: row.expires_at,
  } : null;
}

export async function completeSetup(
  db: D1Database,
  pendingId: string,
  guildId: string,
  userId: string,
  encryptedApiKey: string,
  locale: string,
): Promise<void> {
  const now = Date.now();
  const result = await db.batch([
    db.prepare(
      `INSERT INTO guild_credentials (guild_id, encrypted_api_key, configured_by, locale, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM pending_setups
         WHERE id = ? AND guild_id = ? AND user_id = ? AND expires_at > ?
       )
       ON CONFLICT (guild_id) DO UPDATE SET
         encrypted_api_key = excluded.encrypted_api_key,
         configured_by = excluded.configured_by,
         locale = excluded.locale,
         updated_at = excluded.updated_at`,
    ).bind(guildId, encryptedApiKey, userId, locale, now, now, pendingId, guildId, userId, now),
    db.prepare("DELETE FROM pending_setups WHERE id = ? AND guild_id = ? AND user_id = ?")
      .bind(pendingId, guildId, userId),
  ]);
  if (result[0]?.meta.changes !== 1 || result[1]?.meta.changes !== 1) {
    throw new Error("Pending setup was not completed");
  }
}

export async function getEncryptedApiKey(db: D1Database, guildId: string): Promise<string | null> {
  const row = await db.prepare(
    "SELECT encrypted_api_key FROM guild_credentials WHERE guild_id = ?",
  ).bind(guildId).first<{ encrypted_api_key: string }>();
  return row?.encrypted_api_key ?? null;
}

export async function getGuildSttModel(db: D1Database, guildId: string): Promise<string | null> {
  const row = await db.prepare(
    "SELECT stt_model FROM guild_credentials WHERE guild_id = ?",
  ).bind(guildId).first<{ stt_model: string | null }>();
  return row?.stt_model ?? null;
}

export async function getGuildLocale(db: D1Database, guildId: string): Promise<string | null> {
  const row = await db.prepare(
    "SELECT locale FROM guild_credentials WHERE guild_id = ?",
  ).bind(guildId).first<{ locale: string }>();
  return row?.locale ?? null;
}

export async function setGuildLocale(db: D1Database, guildId: string, locale: string): Promise<boolean> {
  const result = await db.prepare(
    "UPDATE guild_credentials SET locale = ?, updated_at = ? WHERE guild_id = ?",
  ).bind(locale, Date.now(), guildId).run();
  return result.meta.changes === 1;
}

export async function setGuildSttModel(db: D1Database, guildId: string, model: string): Promise<boolean> {
  const result = await db.prepare(
    "UPDATE guild_credentials SET stt_model = ?, updated_at = ? WHERE guild_id = ?",
  ).bind(model, Date.now(), guildId).run();
  return result.meta.changes === 1;
}

export async function deleteCredential(db: D1Database, guildId: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM guild_credentials WHERE guild_id = ?").bind(guildId).run();
  return result.meta.changes === 1;
}

export async function claimJob(db: D1Database, messageId: string, guildId: string): Promise<ClaimedJob | null> {
  const now = Date.now();
  const row = await db.prepare(
    `INSERT INTO transcription_jobs
       (message_id, guild_id, status, attempts, chunks_sent, lease_until, created_at, updated_at)
     VALUES (?, ?, 'processing', 1, 0, ?, ?, ?)
     ON CONFLICT (message_id) DO UPDATE SET
       status = 'processing',
       attempts = transcription_jobs.attempts + 1,
       lease_until = excluded.lease_until,
       updated_at = excluded.updated_at
     WHERE transcription_jobs.status = 'failed'
        OR (transcription_jobs.status = 'processing' AND transcription_jobs.lease_until < ?)
     RETURNING attempts, chunks_sent`,
  ).bind(messageId, guildId, now + JOB_LEASE_MS, now, now, now).first<{
    attempts: number;
    chunks_sent: number;
  }>();
  return row ? { attempts: row.attempts, chunksSent: row.chunks_sent } : null;
}

export async function recordChunkSent(db: D1Database, messageId: string, chunksSent: number): Promise<void> {
  await db.prepare(
    "UPDATE transcription_jobs SET chunks_sent = ?, lease_until = ?, updated_at = ? WHERE message_id = ?",
  ).bind(chunksSent, Date.now() + JOB_LEASE_MS, Date.now(), messageId).run();
}

export async function finishJob(
  db: D1Database,
  messageId: string,
  status: "completed" | "failed",
  errorCode: string | null = null,
): Promise<void> {
  await db.prepare(
    `UPDATE transcription_jobs
     SET status = ?, lease_until = NULL, error_code = ?, updated_at = ?
     WHERE message_id = ?`,
  ).bind(status, errorCode, Date.now(), messageId).run();
}

export async function cleanupDatabase(db: D1Database): Promise<void> {
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM pending_setups WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM transcription_jobs WHERE updated_at < ?").bind(now - 30 * 24 * 60 * 60_000),
  ]);
}

export async function getRuntimeConfig(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM runtime_config WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function putRuntimeConfig(db: D1Database, key: string, value: string): Promise<void> {
  await db.prepare(
    `INSERT INTO runtime_config (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(key, value, Date.now()).run();
}
