import { DurableObject } from "cloudflare:workers";
import { getEncryptedApiKey, getRuntimeConfig, putRuntimeConfig } from "./db.js";
import { addMessageReaction, DiscordApiError, getGatewayBot } from "./discord-api.js";
import { errorName, log } from "./log.js";
import type { GatewayBotInfo, GatewayStatus, VoiceMessageJob } from "./types.js";

const GATEWAY_VERSION = 10;
const GATEWAY_INTENTS = (1 << 0) | (1 << 9) | (1 << 15);
const VOICE_MESSAGE_FLAG = 1 << 13;
const WATCHDOG_INTERVAL_MS = 60_000;
const GATEWAY_INFO_TTL_MS = 6 * 60 * 60_000;
const FATAL_GATEWAY_CLOSE_CODES = new Set([4004, 4010, 4011, 4013, 4014]);
const NON_RESUMABLE_GATEWAY_CLOSE_CODES = new Set([4003, 4005, 4007, 4009]);
const TRANSCRIPTION_REACTION = "🎙️";

interface DesiredShardState {
  enabled: boolean;
  shardId: number;
  shardCount: number;
  gatewayUrl: string;
  notBefore: number;
}

interface ResumeState {
  sessionId: string | null;
  resumeGatewayUrl: string | null;
  sequence: number | null;
}

interface CachedGatewayInfo extends GatewayBotInfo {
  checkedAt: number;
}

export class DiscordGatewayShard extends DurableObject<Env> {
  private desired: DesiredShardState | null = null;
  private socket: WebSocket | null = null;
  private sessionId: string | null = null;
  private resumeGatewayUrl: string | null = null;
  private sequence: number | null = null;
  private heartbeatIntervalMs: number | null = null;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatAcknowledged = true;
  private ready = false;
  private connecting: Promise<void> | null = null;
  private eventsSincePersist = 0;
  private lastPersistedAt = 0;

  public constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const [desired, resume] = await Promise.all([
        ctx.storage.get<DesiredShardState>("desired"),
        ctx.storage.get<ResumeState>("resume"),
      ]);
      this.desired = desired ?? null;
      this.sessionId = resume?.sessionId ?? null;
      this.resumeGatewayUrl = resume?.resumeGatewayUrl ?? null;
      this.sequence = resume?.sequence ?? null;
      this.lastPersistedAt = Date.now();
    });
  }

  public async scheduleStart(
    shardId: number,
    shardCount: number,
    gatewayUrl: string,
    notBefore: number,
  ): Promise<GatewayStatus> {
    validateShard(shardId, shardCount, gatewayUrl);
    const configurationChanged = this.desired !== null && (
      this.desired.shardId !== shardId ||
      this.desired.shardCount !== shardCount ||
      this.desired.gatewayUrl !== gatewayUrl
    );
    if (configurationChanged) {
      this.closeSocket(4000, "Shard configuration changed");
      await this.clearResumeState();
    }

    const existingNotBefore = this.desired?.enabled ? this.desired.notBefore : Number.POSITIVE_INFINITY;
    this.desired = {
      enabled: true,
      shardId,
      shardCount,
      gatewayUrl,
      notBefore: Math.min(existingNotBefore, notBefore),
    };
    await this.ctx.storage.put("desired", this.desired);

    if (
      this.socket?.readyState === WebSocket.OPEN ||
      this.socket?.readyState === WebSocket.CONNECTING ||
      this.connecting
    ) {
      await this.ensureWatchdog();
      return this.getStatus();
    }
    if (this.desired.notBefore > Date.now()) {
      await this.ctx.storage.setAlarm(this.desired.notBefore);
    } else {
      await this.ensureConnected();
      await this.ensureWatchdog();
    }
    return this.getStatus();
  }

  public async stop(): Promise<void> {
    if (this.desired) {
      this.desired = { ...this.desired, enabled: false };
      await this.ctx.storage.put("desired", this.desired);
    }
    await this.ctx.storage.deleteAlarm();
    this.closeSocket(1000, "Shard stopped");
    await this.clearResumeState();
  }

  public getStatus(): GatewayStatus {
    return {
      shardId: this.desired?.shardId ?? -1,
      shardCount: this.desired?.shardCount ?? 0,
      connected: this.socket?.readyState === WebSocket.OPEN,
      ready: this.ready,
      sequence: this.sequence,
      sessionIdPresent: this.sessionId !== null,
    };
  }

  public async alarm(): Promise<void> {
    if (!this.desired?.enabled) return;
    try {
      if (this.desired.notBefore <= Date.now()) await this.ensureConnected();
    } catch (error) {
      log("warn", "Discord Gateway watchdog connection failed", {
        error: errorName(error),
        shardId: this.desired.shardId,
      });
    } finally {
      if (this.desired?.enabled) await this.ensureWatchdog();
    }
  }

  private async ensureConnected(): Promise<void> {
    if (
      !this.desired?.enabled ||
      this.socket?.readyState === WebSocket.OPEN ||
      this.socket?.readyState === WebSocket.CONNECTING
    ) return;
    if (this.connecting) return this.connecting;
    this.connecting = this.openGatewaySocket();
    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  private async openGatewaySocket(): Promise<void> {
    const desired = this.desired;
    if (!desired?.enabled) return;
    const baseUrl = this.sessionId && this.resumeGatewayUrl ? this.resumeGatewayUrl : desired.gatewayUrl;
    const gatewayUrl = new URL(baseUrl);
    gatewayUrl.searchParams.set("v", String(GATEWAY_VERSION));
    gatewayUrl.searchParams.set("encoding", "json");

    const socket = new WebSocket(gatewayUrl.toString());
    this.socket = socket;
    this.ready = false;
    socket.addEventListener("open", () => {
      log("info", "Discord Gateway socket opened", {
        shardId: desired.shardId,
        shardCount: desired.shardCount,
      });
    });
    socket.addEventListener("message", (event) => {
      this.ctx.waitUntil(this.handleGatewayMessage(socket, event.data));
    });
    socket.addEventListener("close", (event) => {
      this.ctx.waitUntil(this.handleSocketClose(socket, event.code, event.reason));
    });
    socket.addEventListener("error", () => {
      log("warn", "Discord Gateway WebSocket error", { shardId: desired.shardId });
    });
  }

  private async handleGatewayMessage(source: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (this.socket !== source) return;
    if (typeof data !== "string") return;
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(data);
      if (!isRecord(parsed)) return;
      payload = parsed;
    } catch {
      return;
    }

    const sequence = payload.s;
    if (typeof sequence === "number") {
      this.sequence = sequence;
      this.eventsSincePersist += 1;
      if (this.eventsSincePersist >= 25 || Date.now() - this.lastPersistedAt >= 30_000) {
        await this.persistResumeState();
      }
    }

    switch (payload.op) {
      case 0:
        await this.handleDispatch(payload.t, payload.d);
        break;
      case 1:
        this.sendHeartbeat();
        break;
      case 7:
        await this.reconnect(1_000, true);
        break;
      case 9:
        if (payload.d !== true) await this.clearResumeState();
        await this.reconnect(randomBetween(1_000, 5_000), payload.d === true);
        break;
      case 10:
        await this.handleHello(payload.d);
        break;
      case 11:
        this.heartbeatAcknowledged = true;
        break;
      default:
        break;
    }
  }

  private async handleHello(data: unknown): Promise<void> {
    if (!isRecord(data) || typeof data.heartbeat_interval !== "number") {
      await this.reconnect(5_000, false);
      return;
    }
    this.heartbeatIntervalMs = data.heartbeat_interval;
    this.heartbeatAcknowledged = true;
    this.scheduleHeartbeat(randomBetween(0, Math.max(1, Math.floor(data.heartbeat_interval))));
    this.sendAuthentication();
  }

  private async handleDispatch(type: unknown, data: unknown): Promise<void> {
    if (type === "READY" && isRecord(data)) {
      this.sessionId = typeof data.session_id === "string" ? data.session_id : null;
      this.resumeGatewayUrl = typeof data.resume_gateway_url === "string" ? data.resume_gateway_url : null;
      this.ready = true;
      await this.persistResumeState();
      log("info", "Discord Gateway shard ready", {
        shardId: this.desired?.shardId,
        shardCount: this.desired?.shardCount,
      });
      return;
    }
    if (type === "RESUMED") {
      this.ready = true;
      await this.persistResumeState();
      log("info", "Discord Gateway shard resumed", { shardId: this.desired?.shardId });
      return;
    }
    if (type === "MESSAGE_CREATE") {
      const job = voiceJobFromDispatch(data);
      if (job && await getEncryptedApiKey(this.env.DB, job.guildId)) {
        await this.env.TRANSCRIPTION_QUEUE.send(job);
        try {
          await addMessageReaction(this.env.DISCORD_TOKEN, job.channelId, job.messageId, TRANSCRIPTION_REACTION);
        } catch (error) {
          log("warn", "Could not add transcription reaction", {
            error: errorName(error),
            status: error instanceof DiscordApiError ? error.status : null,
            guildId: job.guildId,
            messageId: job.messageId,
          });
        }
      }
    }
  }

  private sendAuthentication(): void {
    const desired = this.desired;
    if (!desired) return;
    if (this.sessionId && this.sequence !== null) {
      this.send({
        op: 6,
        d: {
          token: this.env.DISCORD_TOKEN,
          session_id: this.sessionId,
          seq: this.sequence,
        },
      });
      return;
    }
    this.send({
      op: 2,
      d: {
        token: this.env.DISCORD_TOKEN,
        intents: GATEWAY_INTENTS,
        properties: {
          os: "cloudflare-workers",
          browser: "allmodels-discord-transcriber",
          device: "allmodels-discord-transcriber",
        },
        shard: [desired.shardId, desired.shardCount],
      },
    });
  }

  private sendHeartbeat(): void {
    this.send({ op: 1, d: this.sequence });
    this.heartbeatAcknowledged = false;
  }

  private scheduleHeartbeat(delayMs: number): void {
    this.clearHeartbeat();
    this.heartbeatTimer = setTimeout(() => {
      this.ctx.waitUntil(this.onHeartbeatTimer());
    }, delayMs);
  }

  private async onHeartbeatTimer(): Promise<void> {
    if (!this.heartbeatAcknowledged) {
      await this.reconnect(1_000, true);
      return;
    }
    this.sendHeartbeat();
    if (this.heartbeatIntervalMs !== null) this.scheduleHeartbeat(this.heartbeatIntervalMs);
  }

  private send(payload: Record<string, unknown>): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(payload));
  }

  private async reconnect(delayMs: number, preserveSession: boolean): Promise<void> {
    if (!preserveSession) await this.clearResumeState();
    await this.persistResumeState();
    this.closeSocket(4000, "Reconnecting");
    if (this.desired?.enabled) {
      this.desired = { ...this.desired, notBefore: Date.now() + delayMs };
      await this.ctx.storage.put("desired", this.desired);
      await this.ctx.storage.setAlarm(this.desired.notBefore);
    }
  }

  private async handleSocketClose(source: WebSocket, code: number, reason: string): Promise<void> {
    if (this.socket !== source) return;
    this.clearHeartbeat();
    this.socket = null;
    this.ready = false;
    if (NON_RESUMABLE_GATEWAY_CLOSE_CODES.has(code)) await this.clearResumeState();
    else await this.persistResumeState();

    const fatal = FATAL_GATEWAY_CLOSE_CODES.has(code);
    log(fatal ? "error" : "warn", "Discord Gateway socket closed", {
      shardId: this.desired?.shardId,
      code,
      fatal,
      reasonPresent: reason.length > 0,
    });
    if (fatal) {
      if (this.desired) {
        this.desired = { ...this.desired, enabled: false };
        await this.ctx.storage.put("desired", this.desired);
      }
      await this.ctx.storage.deleteAlarm();
      return;
    }
    if (this.desired?.enabled) {
      const delayMs = code === 1000 ? 5_000 : 1_000;
      this.desired = { ...this.desired, notBefore: Date.now() + delayMs };
      await this.ctx.storage.put("desired", this.desired);
      await this.ctx.storage.setAlarm(this.desired.notBefore);
    }
  }

  private closeSocket(code: number, reason: string): void {
    this.clearHeartbeat();
    const socket = this.socket;
    this.socket = null;
    this.ready = false;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      socket.close(code, reason);
    }
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.heartbeatIntervalMs = null;
  }

  private async persistResumeState(): Promise<void> {
    await this.ctx.storage.put<ResumeState>("resume", {
      sessionId: this.sessionId,
      resumeGatewayUrl: this.resumeGatewayUrl,
      sequence: this.sequence,
    });
    this.eventsSincePersist = 0;
    this.lastPersistedAt = Date.now();
  }

  private async clearResumeState(): Promise<void> {
    this.sessionId = null;
    this.resumeGatewayUrl = null;
    this.sequence = null;
    await this.ctx.storage.delete("resume");
  }

  private async ensureWatchdog(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + WATCHDOG_INTERVAL_MS);
  }
}

export async function reconcileGatewayShards(env: Env): Promise<void> {
  const gatewayInfo = await cachedGatewayInfo(env);
  const configuredShardCount = parseShardCount(env.GATEWAY_SHARD_COUNT);
  const shardCount = configuredShardCount ?? gatewayInfo.shards;
  const previousShardCount = Number(await getRuntimeConfig(env.DB, "gateway_shard_count") ?? "0");
  const namespace = env.DISCORD_GATEWAY;

  if (previousShardCount > shardCount) {
    for (let shardId = shardCount; shardId < previousShardCount; shardId += 1) {
      await namespace.getByName(`discord-shard:${shardId}`).stop();
    }
  }

  const maxConcurrency = Math.max(1, gatewayInfo.sessionStartLimit.maxConcurrency);
  const now = Date.now();
  await Promise.all(Array.from({ length: shardCount }, async (_, shardId) => {
    const identifyBatch = Math.floor(shardId / maxConcurrency);
    const notBefore = now + identifyBatch * 5_500;
    await namespace.getByName(`discord-shard:${shardId}`).scheduleStart(
      shardId,
      shardCount,
      gatewayInfo.url,
      notBefore,
    );
  }));
  await putRuntimeConfig(env.DB, "gateway_shard_count", String(shardCount));
}

export async function gatewayStatuses(env: Env): Promise<GatewayStatus[]> {
  const shardCount = Number(await getRuntimeConfig(env.DB, "gateway_shard_count") ?? "0");
  if (!Number.isInteger(shardCount) || shardCount < 1 || shardCount > 10_000) return [];
  const namespace = env.DISCORD_GATEWAY;
  return Promise.all(Array.from({ length: shardCount }, (_, shardId) =>
    namespace.getByName(`discord-shard:${shardId}`).getStatus()
  ));
}

async function cachedGatewayInfo(env: Env): Promise<CachedGatewayInfo> {
  const cached = await getRuntimeConfig(env.DB, "gateway_bot_info");
  if (cached) {
    try {
      const parsed: unknown = JSON.parse(cached);
      if (isCachedGatewayInfo(parsed) && Date.now() - parsed.checkedAt < GATEWAY_INFO_TTL_MS) return parsed;
    } catch {
      // Fetch a fresh value below.
    }
  }
  const live = await getGatewayBot(env.DISCORD_TOKEN);
  const result: CachedGatewayInfo = { ...live, checkedAt: Date.now() };
  await putRuntimeConfig(env.DB, "gateway_bot_info", JSON.stringify(result));
  return result;
}

function voiceJobFromDispatch(data: unknown): VoiceMessageJob | null {
  if (!isRecord(data) || typeof data.flags !== "number" || (data.flags & VOICE_MESSAGE_FLAG) === 0) return null;
  if (typeof data.id !== "string" || typeof data.channel_id !== "string" || typeof data.guild_id !== "string") return null;
  if (isRecord(data.author) && data.author.bot === true) return null;
  if (!Array.isArray(data.attachments) || !isRecord(data.attachments[0])) return null;
  const attachment = data.attachments[0];
  if (
    typeof attachment.url !== "string" ||
    typeof attachment.filename !== "string" ||
    typeof attachment.content_type !== "string" ||
    !attachment.content_type.startsWith("audio/") ||
    typeof attachment.size !== "number"
  ) return null;
  const duration = attachment.duration_secs;
  if (!(typeof duration === "number" || duration === undefined || duration === null)) return null;

  return {
    messageId: data.id,
    channelId: data.channel_id,
    guildId: data.guild_id,
    attachment: {
      url: attachment.url,
      filename: attachment.filename,
      contentType: attachment.content_type,
      size: attachment.size,
      durationSeconds: typeof duration === "number" ? duration : null,
    },
  };
}

function parseShardCount(value: string): number | null {
  if (value === "auto") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
    throw new Error("GATEWAY_SHARD_COUNT must be 'auto' or an integer between 1 and 10000");
  }
  return parsed;
}

function validateShard(shardId: number, shardCount: number, gatewayUrl: string): void {
  if (!Number.isInteger(shardId) || !Number.isInteger(shardCount) || shardId < 0 || shardCount < 1 || shardId >= shardCount) {
    throw new Error("Invalid Discord shard configuration");
  }
  const url = new URL(gatewayUrl);
  if (url.protocol !== "wss:") throw new Error("Discord Gateway URL must use WSS");
}

function randomBetween(minimum: number, maximum: number): number {
  const range = Math.max(1, maximum - minimum);
  const random = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
  return minimum + (random % range);
}

function isCachedGatewayInfo(value: unknown): value is CachedGatewayInfo {
  return isRecord(value)
    && typeof value.url === "string"
    && typeof value.shards === "number"
    && typeof value.checkedAt === "number"
    && isRecord(value.sessionStartLimit)
    && typeof value.sessionStartLimit.maxConcurrency === "number";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
