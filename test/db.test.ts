import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  claimJob,
  completeSetup,
  finishJob,
  getEncryptedApiKey,
  getGuildSttModel,
  getPendingSetup,
  savePendingSetup,
  setGuildSttModel,
} from "../src/db.js";

describe("D1 setup state", () => {
  it("atomically consumes a pending setup and stores the encrypted key", async () => {
    const pending = await savePendingSetup(env.DB, "guild-1", "user-1", "owner@example.com");

    expect(await getPendingSetup(env.DB, pending.id)).toMatchObject({
      guildId: "guild-1",
      userId: "user-1",
      email: "owner@example.com",
    });

    await completeSetup(env.DB, pending.id, "guild-1", "user-1", "v1.iv.ciphertext");

    expect(await getPendingSetup(env.DB, pending.id)).toBeNull();
    expect(await getEncryptedApiKey(env.DB, "guild-1")).toBe("v1.iv.ciphertext");
    expect(await getGuildSttModel(env.DB, "guild-1")).toBeNull();
    expect(await setGuildSttModel(env.DB, "guild-1", "openai/gpt-4o-transcribe")).toBe(true);
    expect(await getGuildSttModel(env.DB, "guild-1")).toBe("openai/gpt-4o-transcribe");
  });

  it("does not store a credential for a missing pending setup", async () => {
    await expect(
      completeSetup(env.DB, "missing", "guild-2", "user-2", "v1.iv.ciphertext"),
    ).rejects.toThrow("Pending setup was not completed");

    expect(await getEncryptedApiKey(env.DB, "guild-2")).toBeNull();
    expect(await setGuildSttModel(env.DB, "guild-2", "deepgram/nova-3")).toBe(false);
  });
});

describe("D1 transcription leases", () => {
  it("deduplicates active/completed jobs and reclaims failed jobs", async () => {
    expect(await claimJob(env.DB, "message-1", "guild-1")).toMatchObject({ attempts: 1, chunksSent: 0 });
    expect(await claimJob(env.DB, "message-1", "guild-1")).toBeNull();

    await finishJob(env.DB, "message-1", "failed", "network");
    expect(await claimJob(env.DB, "message-1", "guild-1")).toMatchObject({ attempts: 2, chunksSent: 0 });

    await finishJob(env.DB, "message-1", "completed");
    expect(await claimJob(env.DB, "message-1", "guild-1")).toBeNull();
  });
});
