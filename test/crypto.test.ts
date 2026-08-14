import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, verifyDiscordSignature } from "../src/crypto.js";

const KEY = btoa("0123456789abcdef0123456789abcdef");
const OTHER_KEY = btoa("abcdef0123456789abcdef0123456789");

describe("encrypted guild credentials", () => {
  it("round-trips a secret without embedding plaintext", async () => {
    const encrypted = await encryptSecret("am-secret-value", KEY);

    expect(encrypted).toMatch(/^v1\./);
    expect(encrypted).not.toContain("am-secret-value");
    await expect(decryptSecret(encrypted, KEY)).resolves.toBe("am-secret-value");
  });

  it("rejects the wrong encryption key", async () => {
    const encrypted = await encryptSecret("am-secret-value", KEY);

    await expect(decryptSecret(encrypted, OTHER_KEY)).rejects.toThrow();
  });
});

describe("Discord request signatures", () => {
  it("fails closed for malformed signatures", async () => {
    await expect(verifyDiscordSignature("not-hex", "bad", "123", new Uint8Array())).resolves.toBe(false);
  });
});
