import { describe, expect, it } from "vitest";
import { discordCommands } from "../src/commands.js";
import {
  DISCORD_LOCALES,
  commandDescriptionLocalizations,
  normalizeLocale,
  translate,
} from "../src/i18n.js";
import { splitTranscript } from "../src/transcription.js";

describe("Discord localization", () => {
  it("covers every Discord locale with localized command descriptions", () => {
    expect(DISCORD_LOCALES).toHaveLength(31);
    for (const key of [
      "commandDescription",
      "setupDescription",
      "statusDescription",
      "modelDescription",
      "logoutDescription",
    ] as const) {
      const localizations = commandDescriptionLocalizations(key);
      expect(Object.keys(localizations)).toEqual([...DISCORD_LOCALES]);
      expect(Object.values(localizations).every((value) => value.length > 0 && value.length <= 100)).toBe(true);
    }
  });

  it("keeps stable command identifiers while registering localized descriptions", () => {
    const command = discordCommands[0];
    expect(command.name).toBe("speech");
    expect(command.options.map((option) => option.name)).toEqual(["setup", "status", "model", "logout"]);
    expect(Object.keys(command.description_localizations)).toHaveLength(DISCORD_LOCALES.length);
  });

  it("resolves supported locales, falls back to English, and interpolates safely", () => {
    expect(normalizeLocale("ja")).toBe("ja");
    expect(normalizeLocale("ko")).toBe("en-US");
    expect(translate("ja", "modelSet", { model: "`deepgram/nova-3`" }))
      .toContain("`deepgram/nova-3`");
    expect(translate("ja", "modelSet")).toContain("{model}");
  });

  it("localizes empty-transcript replies without changing actual transcripts", () => {
    expect(splitTranscript("  ", "ja")).toEqual([translate("ja", "noSpeech")]);
    expect(splitTranscript("bonjour", "ja")).toEqual(["bonjour"]);
  });

  it("keeps modal and component labels within Discord limits", () => {
    for (const locale of DISCORD_LOCALES) {
      expect(translate(locale, "emailTitle").length).toBeLessThanOrEqual(45);
      expect(translate(locale, "codeTitle").length).toBeLessThanOrEqual(45);
      expect(translate(locale, "emailLabel").length).toBeLessThanOrEqual(45);
      expect(translate(locale, "codeLabel").length).toBeLessThanOrEqual(45);
      expect(translate(locale, "logoutButton").length).toBeLessThanOrEqual(80);
      expect(translate(locale, "enterCode").length).toBeLessThanOrEqual(80);
      expect(translate(locale, "chooseAuthorPlaceholder").length).toBeLessThanOrEqual(150);
      expect(translate(locale, "chooseModelPlaceholder").length).toBeLessThanOrEqual(150);
    }
  });
});
