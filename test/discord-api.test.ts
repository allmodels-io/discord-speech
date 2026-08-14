import { afterEach, describe, expect, it, vi } from "vitest";
import { addMessageReaction } from "../src/discord-api.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Discord reactions", () => {
  it("adds the URL-encoded microphone reaction as the bot", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        "https://discord.com/api/v10/channels/channel-1/messages/message-1/reactions/%F0%9F%8E%99%EF%B8%8F/@me",
      );
      expect(init?.method).toBe("PUT");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bot bot-token");
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(addMessageReaction("bot-token", "channel-1", "message-1", "🎙️")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
