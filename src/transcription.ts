import { AllModelsError, transcribeAudio } from "./allmodels.js";
import { decryptSecret } from "./crypto.js";
import { claimJob, finishJob, getEncryptedApiKey, getGuildLocale, getGuildSttModel, recordChunkSent } from "./db.js";
import { DiscordApiError, replyToMessage } from "./discord-api.js";
import { DEFAULT_LOCALE, normalizeLocale, translate } from "./i18n.js";
import type { DiscordLocale } from "./i18n.js";
import { errorName, log } from "./log.js";
import type { VoiceMessageJob } from "./types.js";

const MAX_ATTEMPTS = 4;
const DISCORD_MESSAGE_LIMIT = 1_850;
const HTTP_TIMEOUT_MS = 120_000;

class AudioDownloadError extends Error {
  public constructor(
    message: string,
    public readonly permanent: boolean,
  ) {
    super(message);
    this.name = "AudioDownloadError";
  }
}

export async function handleTranscriptionBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  await Promise.all(batch.messages.map(async (message) => {
    const job = parseVoiceMessageJob(message.body);
    if (!job) {
      log("warn", "Discarding invalid transcription queue message", { queueMessageId: message.id });
      message.ack();
      return;
    }

    try {
      await processJob(job, env);
      message.ack();
    } catch (error) {
      const claimed = await currentClaim(env.DB, job.messageId);
      const attempts = claimed ?? 1;
      const permanent = isPermanent(error) || attempts >= MAX_ATTEMPTS;
      log("warn", "Voice message transcription failed", {
        error: errorName(error),
        status: errorStatus(error),
        guildId: job.guildId,
        messageId: job.messageId,
        attempts,
        permanent,
      });

      if (permanent) {
        await sendTerminalError(job, env, error).catch(() => undefined);
        await finishJob(env.DB, job.messageId, "completed", errorCode(error));
        message.ack();
      } else {
        await finishJob(env.DB, job.messageId, "failed", errorCode(error));
        const delaySeconds = error instanceof DiscordApiError && error.retryAfterSeconds !== null
          ? Math.min(600, Math.max(1, Math.ceil(error.retryAfterSeconds)))
          : Math.min(300, 2 ** attempts * 5);
        message.retry({ delaySeconds });
      }
    }
  }));
}

async function processJob(job: VoiceMessageJob, env: Env): Promise<void> {
  const claim = await claimJob(env.DB, job.messageId, job.guildId);
  if (!claim) return;

  const maxBytes = positiveNumber(env.MAX_AUDIO_BYTES, 25 * 1024 * 1024);
  const maxDuration = positiveNumber(env.MAX_AUDIO_DURATION_SECONDS, 20 * 60);
  if (job.attachment.size > maxBytes) throw new AudioDownloadError("Voice message is too large", true);
  if (job.attachment.durationSeconds !== null && job.attachment.durationSeconds > maxDuration) {
    throw new AudioDownloadError("Voice message is too long", true);
  }

  const encryptedApiKey = await getEncryptedApiKey(env.DB, job.guildId);
  if (!encryptedApiKey) {
    await finishJob(env.DB, job.messageId, "completed", "guild_not_configured");
    return;
  }
  const apiKey = await decryptSecret(encryptedApiKey, env.BOT_ENCRYPTION_KEY);
  const locale = normalizeLocale(await getGuildLocale(env.DB, job.guildId));
  const model = await getGuildSttModel(env.DB, job.guildId) ?? env.ALLMODELS_STT_MODEL;
  const audio = await downloadAudio(job.attachment.url, maxBytes);
  const transcript = await transcribeAudio(
    env.ALLMODELS_BASE_URL,
    apiKey,
    model,
    audio,
    job.attachment.filename,
    job.attachment.contentType,
    maxBytes,
  );
  const chunks = splitTranscript(transcript, locale);

  for (let index = claim.chunksSent; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    if (chunk === undefined) break;
    await replyToMessage(
      env.DISCORD_TOKEN,
      job.guildId,
      job.channelId,
      job.messageId,
      chunk,
      `${job.messageId}:${index}`,
    );
    await recordChunkSent(env.DB, job.messageId, index + 1);
  }
  await finishJob(env.DB, job.messageId, "completed");
  log("info", "Voice message transcribed", {
    guildId: job.guildId,
    messageId: job.messageId,
    chunks: chunks.length,
  });
}

async function downloadAudio(url: string, maxBytes: number): Promise<Response> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !isDiscordCdnHost(parsed.hostname)) {
    throw new AudioDownloadError("Unexpected Discord attachment URL", true);
  }
  let response: Response;
  try {
    response = await fetch(parsed, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  } catch {
    throw new AudioDownloadError("Could not download Discord attachment", false);
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new AudioDownloadError(`Discord attachment download failed with status ${response.status}`, response.status === 404);
  }
  const contentLength = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body.cancel();
    throw new AudioDownloadError("Voice message is too large", true);
  }
  return response;
}

async function sendTerminalError(job: VoiceMessageJob, env: Env, error: unknown): Promise<void> {
  const locale = normalizeLocale(await getGuildLocale(env.DB, job.guildId));
  let content = translate(locale, "transcribeFailed");
  if (error instanceof AudioDownloadError && error.permanent) {
    content = error.message.includes("long")
      ? translate(locale, "tooLong")
      : translate(locale, "fileUnavailable");
  } else if (error instanceof AllModelsError && (error.status === 401 || error.status === 403)) {
    content = translate(locale, "connectionAttention", { setupCommand: "`/speech setup`" });
  }
  await replyToMessage(
    env.DISCORD_TOKEN,
    job.guildId,
    job.channelId,
    job.messageId,
    content,
    `${job.messageId}:error`,
  );
}

export function splitTranscript(text: string, locale: DiscordLocale = DEFAULT_LOCALE): string[] {
  let remaining = text.trim();
  if (!remaining) return [translate(locale, "noSpeech")];
  const chunks: string[] = [];
  while (remaining.length > DISCORD_MESSAGE_LIMIT) {
    const window = remaining.slice(0, DISCORD_MESSAGE_LIMIT + 1);
    const preferredBreak = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const breakAt = preferredBreak >= Math.floor(DISCORD_MESSAGE_LIMIT / 2)
      ? preferredBreak
      : DISCORD_MESSAGE_LIMIT;
    chunks.push(remaining.slice(0, breakAt).trim());
    remaining = remaining.slice(breakAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function parseVoiceMessageJob(value: unknown): VoiceMessageJob | null {
  if (!isRecord(value) || !isRecord(value.attachment)) return null;
  const attachment = value.attachment;
  if (
    typeof value.messageId !== "string" ||
    typeof value.channelId !== "string" ||
    typeof value.guildId !== "string" ||
    typeof attachment.url !== "string" ||
    typeof attachment.filename !== "string" ||
    typeof attachment.contentType !== "string" ||
    typeof attachment.size !== "number" ||
    !(typeof attachment.durationSeconds === "number" || attachment.durationSeconds === null)
  ) return null;
  return {
    messageId: value.messageId,
    channelId: value.channelId,
    guildId: value.guildId,
    attachment: {
      url: attachment.url,
      filename: attachment.filename,
      contentType: attachment.contentType,
      size: attachment.size,
      durationSeconds: attachment.durationSeconds,
    },
  };
}

async function currentClaim(db: D1Database, messageId: string): Promise<number | null> {
  const row = await db.prepare(
    "SELECT attempts FROM transcription_jobs WHERE message_id = ?",
  ).bind(messageId).first<{ attempts: number }>();
  return row?.attempts ?? null;
}

function isPermanent(error: unknown): boolean {
  return (error instanceof AudioDownloadError && error.permanent)
    || (error instanceof AllModelsError && error.status !== null && [400, 401, 403, 404, 413].includes(error.status))
    || (error instanceof DiscordApiError && [400, 401, 403, 404].includes(error.status));
}

function errorStatus(error: unknown): number | null {
  if (error instanceof AllModelsError || error instanceof DiscordApiError) return error.status;
  return null;
}

function errorCode(error: unknown): string {
  if (error instanceof AllModelsError) return `allmodels_${error.status ?? "network"}`;
  if (error instanceof DiscordApiError) return `discord_${error.status}`;
  if (error instanceof AudioDownloadError) return error.permanent ? "audio_invalid" : "audio_network";
  return "internal";
}

function positiveNumber(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function isDiscordCdnHost(hostname: string): boolean {
  return hostname === "cdn.discordapp.com"
    || hostname === "media.discordapp.net"
    || hostname.endsWith(".discordapp.com")
    || hostname.endsWith(".discordapp.net");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
