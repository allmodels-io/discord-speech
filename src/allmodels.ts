export class AllModelsError extends Error {
  public constructor(
    message: string,
    public readonly status: number | null,
  ) {
    super(message);
    this.name = "AllModelsError";
  }
}

export interface AccountBalance {
  state: string;
  paidBalanceUsd: number | null;
  promotionalCredits: number | null;
}

export interface SttModelProvider {
  id: string;
  streaming: boolean;
  synchronous: boolean;
  batch: boolean;
}

export interface SttModel {
  id: string;
  author: string;
  name: string;
  providers: SttModelProvider[];
}

export async function requestSignupCode(baseUrl: string, email: string): Promise<void> {
  await allModelsJson(baseUrl, "/account/agent-signup", null, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
}

export async function verifySignupCode(baseUrl: string, email: string, code: string): Promise<string> {
  const data = await allModelsJson(baseUrl, "/account/agent-signup/verify", null, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, code }),
  });
  if (!isRecord(data) || typeof data.apiKey !== "string" || data.apiKey.length === 0) {
    throw new AllModelsError("AllModels returned an invalid verification response", null);
  }
  return data.apiKey;
}

export async function getAccountBalance(baseUrl: string, apiKey: string): Promise<AccountBalance> {
  const data = await allModelsJson(baseUrl, "/account/balance", apiKey);
  if (!isRecord(data)) throw new AllModelsError("AllModels returned an invalid balance response", null);
  return {
    state: typeof data.state === "string" ? data.state : "unknown",
    paidBalanceUsd: typeof data.paid_balance_usd === "number" ? data.paid_balance_usd : null,
    promotionalCredits: typeof data.promotional_credits === "number" ? data.promotional_credits : null,
  };
}

export async function listSttModels(baseUrl: string): Promise<SttModel[]> {
  const data = await allModelsJson(baseUrl, "/v1/models", null);
  if (!isRecord(data) || !Array.isArray(data.stt)) {
    throw new AllModelsError("AllModels returned an invalid model catalogue", null);
  }

  const models: SttModel[] = [];
  for (const value of data.stt) {
    if (!isRecord(value) || typeof value.id !== "string") continue;
    const separator = value.id.indexOf("/");
    if (separator <= 0 || separator === value.id.length - 1 || value.id.length > 100) continue;
    const providers = Array.isArray(value.providers)
      ? value.providers.flatMap((provider): SttModelProvider[] => {
        if (!isRecord(provider) || typeof provider.id !== "string") return [];
        return [{
          id: provider.id,
          streaming: provider.streaming === true,
          synchronous: provider.synchronous === true,
          batch: provider.batch === true,
        }];
      })
      : [];
    if (!providers.some((provider) => provider.synchronous)) continue;
    models.push({
      id: value.id,
      author: value.id.slice(0, separator),
      name: value.id.slice(separator + 1),
      providers,
    });
  }
  return models.sort((left, right) => left.id.localeCompare(right.id));
}

export async function transcribeAudio(
  baseUrl: string,
  apiKey: string,
  model: string,
  audioResponse: Response,
  filename: string,
  contentType: string,
  maxBytes: number,
): Promise<string> {
  if (!audioResponse.body) throw new AllModelsError("Discord returned no audio body", null);
  const boundary = `discord-speech-${crypto.randomUUID()}`;
  const body = multipartAudioStream(
    boundary,
    audioResponse.body,
    safeFilename(filename),
    contentType,
    model,
    maxBytes,
  );
  const data = await allModelsJson(baseUrl, "/oai/audio/transcriptions", apiKey, {
    method: "POST",
    headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body,
  });
  if (typeof data === "string") return data.trim();
  if (isRecord(data) && typeof data.text === "string") return data.text.trim();
  throw new AllModelsError("AllModels returned an invalid transcription response", null);
}

function multipartAudioStream(
  boundary: string,
  audio: ReadableStream<Uint8Array>,
  filename: string,
  contentType: string,
  model: string,
  maxBytes: number,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const header = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    `Content-Type: ${contentType}\r\n\r\n`,
  );
  const footer = encoder.encode(`\r\n--${boundary}--\r\n`);
  const reader = audio.getReader();
  let stage: "header" | "audio" | "footer" | "done" = "header";
  let bytesRead = 0;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (stage === "header") {
        controller.enqueue(header);
        stage = "audio";
        return;
      }
      if (stage === "audio") {
        const result = await reader.read();
        if (!result.done) {
          bytesRead += result.value.byteLength;
          if (bytesRead > maxBytes) {
            await reader.cancel();
            controller.error(new AllModelsError("Audio exceeded the configured size limit", 413));
            return;
          }
          controller.enqueue(result.value);
          return;
        }
        stage = "footer";
      }
      if (stage === "footer") {
        controller.enqueue(footer);
        stage = "done";
        controller.close();
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

async function allModelsJson(
  baseUrl: string,
  path: string,
  apiKey: string | null,
  init: RequestInit = {},
): Promise<unknown> {
  const headers = new Headers(init.headers);
  if (apiKey) headers.set("Authorization", `Bearer ${apiKey}`);
  let response: Response;
  try {
    response = await fetch(new URL(path, ensureTrailingSlash(baseUrl)), { ...init, headers });
  } catch (error) {
    if (error instanceof AllModelsError) throw error;
    if (error instanceof Error && error.cause instanceof AllModelsError) throw error.cause;
    throw new AllModelsError("Could not reach AllModels", null);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new AllModelsError(`AllModels request failed with status ${response.status}`, response.status);
  }
  try {
    return await response.json();
  } catch {
    throw new AllModelsError("AllModels returned an invalid JSON response", response.status);
  }
}

function safeFilename(filename: string): string {
  const sanitized = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  return sanitized || "voice-message.ogg";
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
