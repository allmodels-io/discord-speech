import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import { discordCommands } from "../src/commands.js";
import { splitTranscript } from "../src/transcription.js";

describe("Worker routes", () => {
  it("returns health without touching external services", async () => {
    const response = await worker.fetch(
      new Request("https://example.test/healthz"),
      env,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("rejects unsigned Discord interactions", async () => {
    const response = await worker.fetch(
      new Request("https://example.test/discord/interactions", {
        method: "POST",
        body: JSON.stringify({ type: 1 }),
      }),
      env,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(401);
  });
});

describe("Discord commands", () => {
  it("registers setup, status, model, and logout under /speech", () => {
    expect(discordCommands.map((command) => command.name)).toEqual(["speech"]);
    expect(discordCommands[0].options.map((option) => option.name)).toEqual(["setup", "status", "model", "logout"]);
  });
});

describe("Discord transcript formatting", () => {
  it("returns a short transcript without a heading", () => {
    expect(splitTranscript("this is a test this is a test one two three")).toEqual([
      "this is a test this is a test one two three",
    ]);
  });

  it("uses a fallback when no speech was detected", () => {
    expect(splitTranscript("  ")).toEqual(["No speech was detected."]);
  });

  it("keeps every reply chunk within the configured content budget", () => {
    const transcript = Array.from({ length: 800 }, (_, index) => `word-${index}`).join(" ");
    const chunks = splitTranscript(transcript);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 1_850)).toBe(true);
    expect(chunks.join(" ")).toBe(transcript);
  });
});

describe("Gateway Durable Object", () => {
  it("starts with a disconnected, unconfigured status", async () => {
    const status = await env.DISCORD_GATEWAY.getByName("test-shard").getStatus();

    expect(status).toEqual({
      shardId: -1,
      shardCount: 0,
      connected: false,
      ready: false,
      sequence: null,
      sessionIdPresent: false,
    });
  });
});
