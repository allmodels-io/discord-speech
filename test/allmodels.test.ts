import { afterEach, describe, expect, it, vi } from "vitest";
import { listSttModels, transcribeAudio } from "../src/allmodels.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AllModels transcription upload", () => {
  it("streams an OpenAI-compatible multipart request", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.allmodels.io/oai/audio/transcriptions");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer api-key");
      const contentType = new Headers(init?.headers).get("Content-Type");
      expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(init?.body).toBeInstanceOf(ReadableStream);
      const body = await new Response(init?.body).text();
      expect(body).toContain('name="model"\r\n\r\ndeepgram/nova-3');
      expect(body).toContain('filename="voice_note.ogg"');
      expect(body).toContain("voice-bytes");
      return Response.json({ text: "hello from the voice note" });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(transcribeAudio(
      "https://api.allmodels.io",
      "api-key",
      "deepgram/nova-3",
      new Response("voice-bytes"),
      "voice note.ogg",
      "audio/ogg",
      1024,
    )).resolves.toBe("hello from the voice note");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("aborts the upload when streamed audio exceeds the limit", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      await new Response(init?.body).arrayBuffer();
      return Response.json({ text: "unreachable" });
    }));

    await expect(transcribeAudio(
      "https://api.allmodels.io",
      "api-key",
      "deepgram/nova-3",
      new Response("too many bytes"),
      "voice.ogg",
      "audio/ogg",
      4,
    )).rejects.toMatchObject({ status: 413 });
  });
});

describe("AllModels model catalogue", () => {
  it("returns only synchronous STT models grouped by canonical author and name", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.allmodels.io/v1/models");
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      return Response.json({
        tts: [{ id: "fish/s2-pro", providers: [{ id: "fish", synchronous: true }] }],
        stt: [
          {
            id: "deepgram/nova-3",
            providers: [{ id: "deepgram", streaming: true, synchronous: true, batch: false }],
          },
          {
            id: "realtime/only",
            providers: [{ id: "realtime", streaming: true, synchronous: false }],
          },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(listSttModels("https://api.allmodels.io")).resolves.toEqual([{
      id: "deepgram/nova-3",
      author: "deepgram",
      name: "nova-3",
      providers: [{ id: "deepgram", streaming: true, synchronous: true, batch: false }],
    }]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
