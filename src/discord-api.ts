import type { GatewayBotInfo } from "./types.js";

const DISCORD_API = "https://discord.com/api/v10";

export class DiscordApiError extends Error {
  public constructor(
    message: string,
    public readonly status: number,
    public readonly retryAfterSeconds: number | null,
  ) {
    super(message);
    this.name = "DiscordApiError";
  }
}

export async function getGatewayBot(token: string): Promise<GatewayBotInfo> {
  const data = await discordJson("/gateway/bot", token);
  if (!isRecord(data) || typeof data.url !== "string" || typeof data.shards !== "number") {
    throw new DiscordApiError("Discord returned invalid Gateway metadata", 502, null);
  }
  const limit = data.session_start_limit;
  if (!isRecord(limit) || typeof limit.max_concurrency !== "number") {
    throw new DiscordApiError("Discord returned invalid session limits", 502, null);
  }
  return {
    url: data.url,
    shards: data.shards,
    sessionStartLimit: { maxConcurrency: limit.max_concurrency },
  };
}

export async function editOriginalInteraction(
  applicationId: string,
  interactionToken: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await discordJson(`/webhooks/${applicationId}/${interactionToken}/messages/@original`, null, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function addMessageReaction(
  token: string,
  channelId: string,
  messageId: string,
  emoji: string,
): Promise<void> {
  const encodedEmoji = encodeURIComponent(emoji);
  await discordJson(`/channels/${channelId}/messages/${messageId}/reactions/${encodedEmoji}/@me`, token, {
    method: "PUT",
  });
}

export async function replyToMessage(
  token: string,
  guildId: string,
  channelId: string,
  messageId: string,
  content: string,
  nonce: string,
): Promise<void> {
  await discordJson(`/channels/${channelId}/messages`, token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content,
      nonce,
      enforce_nonce: true,
      allowed_mentions: { parse: [], replied_user: false },
      message_reference: {
        message_id: messageId,
        channel_id: channelId,
        guild_id: guildId,
        fail_if_not_exists: false,
      },
    }),
  });
}

export async function registerDiscordCommands(
  applicationId: string,
  token: string,
  commands: readonly unknown[],
  guildId?: string,
): Promise<void> {
  const path = guildId
    ? `/applications/${applicationId}/guilds/${guildId}/commands`
    : `/applications/${applicationId}/commands`;
  await discordJson(path, token, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(commands),
  });
}

async function discordJson(path: string, token: string | null, init: RequestInit = {}): Promise<unknown> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bot ${token}`);
  let response: Response;
  try {
    response = await fetch(`${DISCORD_API}${path}`, { ...init, headers });
  } catch {
    throw new DiscordApiError("Could not reach Discord", 503, null);
  }

  if (!response.ok) {
    const retryAfterSeconds = await readRetryAfter(response);
    throw new DiscordApiError(`Discord request failed with status ${response.status}`, response.status, retryAfterSeconds);
  }
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch {
    throw new DiscordApiError("Discord returned an invalid JSON response", response.status, null);
  }
}

async function readRetryAfter(response: Response): Promise<number | null> {
  if (response.status !== 429) return null;
  try {
    const data: unknown = await response.json();
    return isRecord(data) && typeof data.retry_after === "number" ? data.retry_after : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
