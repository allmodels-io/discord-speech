import {
  AllModelsError,
  getAccountBalance,
  listSttModels,
  requestSignupCode,
  verifySignupCode,
} from "./allmodels.js";
import type { SttModel } from "./allmodels.js";
import { decryptSecret, encryptSecret, verifyDiscordSignature } from "./crypto.js";
import {
  completeSetup,
  deleteCredential,
  getEncryptedApiKey,
  getGuildSttModel,
  getPendingSetup,
  savePendingSetup,
  setGuildLocale,
  setGuildSttModel,
} from "./db.js";
import { editOriginalInteraction } from "./discord-api.js";
import { formatUsd, normalizeLocale, translate } from "./i18n.js";
import type { DiscordLocale, MessageKey } from "./i18n.js";
import { errorName, log } from "./log.js";

const INTERACTION_PING = 1;
const INTERACTION_COMMAND = 2;
const INTERACTION_COMPONENT = 3;
const INTERACTION_MODAL = 5;
const RESPONSE_PONG = 1;
const RESPONSE_MESSAGE = 4;
const RESPONSE_DEFERRED_MESSAGE = 5;
const RESPONSE_DEFERRED_UPDATE = 6;
const RESPONSE_UPDATE_MESSAGE = 7;
const RESPONSE_MODAL = 9;
const EPHEMERAL = 64;
const MANAGE_GUILD = 1n << 5n;
const EMAIL_MODAL_ID = "speech:setup-email";
const CODE_BUTTON_PREFIX = "speech:setup-code:";
const CODE_MODAL_PREFIX = "speech:verify-code:";
const LOGOUT_PREFIX = "speech:logout:";
const MODEL_AUTHOR_PREFIX = "speech:model-author:";
const MODEL_SELECT_PREFIX = "speech:model-select:";
const MAX_INTERACTION_BYTES = 1024 * 1024;
const MAX_SELECT_OPTIONS = 25;

type Interaction = Record<string, unknown>;

const COMMAND_PARAMS = {
  setupCommand: "`/speech setup`",
  modelCommand: "`/speech model`",
} as const;

export async function handleDiscordInteraction(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const signature = request.headers.get("X-Signature-Ed25519");
  const timestamp = request.headers.get("X-Signature-Timestamp");
  const declaredLength = Number(request.headers.get("Content-Length"));
  if (!signature || !timestamp || (Number.isFinite(declaredLength) && declaredLength > MAX_INTERACTION_BYTES)) {
    return new Response("Invalid request", { status: 401 });
  }

  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_INTERACTION_BYTES) return new Response("Invalid request", { status: 413 });
  if (!(await verifyDiscordSignature(env.DISCORD_PUBLIC_KEY, signature, timestamp, body))) {
    return new Response("Invalid request signature", { status: 401 });
  }

  let interaction: Interaction;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    if (!isRecord(parsed)) throw new Error("Invalid interaction");
    interaction = parsed;
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  if (interaction.type === INTERACTION_PING) return interactionResponse(RESPONSE_PONG);
  if (!isManagerInteraction(interaction)) {
    return localizedEphemeral(interaction, "managerOnly");
  }

  const guildId = stringField(interaction, "guild_id");
  if (guildId) ctx.waitUntil(setGuildLocale(env.DB, guildId, serverLocale(interaction)).then(() => undefined));

  try {
    if (interaction.type === INTERACTION_COMMAND) return handleCommand(interaction, env, ctx);
    if (interaction.type === INTERACTION_COMPONENT) return await handleComponent(interaction, env, ctx);
    if (interaction.type === INTERACTION_MODAL) return handleModal(interaction, env, ctx);
    return localizedEphemeral(interaction, "unsupported");
  } catch (error) {
    log("error", "Discord interaction failed", {
      error: errorName(error),
      interactionId: stringField(interaction, "id"),
      guildId: stringField(interaction, "guild_id"),
    });
    return localizedEphemeral(interaction, "genericError");
  }
}

function handleCommand(interaction: Interaction, env: Env, ctx: ExecutionContext): Response {
  const command = getCommandName(interaction);
  if (command !== "speech") return localizedEphemeral(interaction, "unknownCommand");

  const subcommand = getSubcommand(interaction);
  if (subcommand === "setup") return emailModal(userLocale(interaction));
  if (subcommand === "status") {
    ctx.waitUntil(runStatus(interaction, env));
    return deferredEphemeral();
  }
  if (subcommand === "model") {
    ctx.waitUntil(runModelAuthors(interaction, env));
    return deferredEphemeral();
  }
  if (subcommand === "logout") {
    const guildId = requiredString(interaction, "guild_id");
    const userId = interactionUserId(interaction);
    return interactionResponse(RESPONSE_MESSAGE, {
      content: localized(interaction, "logoutPrompt"),
      flags: EPHEMERAL,
      components: [{
        type: 1,
        components: [{
          type: 2,
          style: 4,
          label: localized(interaction, "logoutButton"),
          custom_id: `${LOGOUT_PREFIX}${guildId}:${userId}`,
        }],
      }],
    });
  }
  return localizedEphemeral(interaction, "unknownCommand");
}

async function handleComponent(interaction: Interaction, env: Env, ctx: ExecutionContext): Promise<Response> {
  const customId = interactionCustomId(interaction);
  if (customId.startsWith(CODE_BUTTON_PREFIX)) {
    const pendingId = customId.slice(CODE_BUTTON_PREFIX.length);
    const pending = await getPendingSetup(env.DB, pendingId);
    if (!pending || pending.guildId !== requiredString(interaction, "guild_id") || pending.userId !== interactionUserId(interaction)) {
      return localizedEphemeral(interaction, "setupExpired", COMMAND_PARAMS);
    }
    return codeModal(userLocale(interaction), pending.id);
  }

  if (customId.startsWith(LOGOUT_PREFIX)) {
    const [guildId, userId] = customId.slice(LOGOUT_PREFIX.length).split(":");
    if (guildId !== stringField(interaction, "guild_id") || userId !== interactionUserId(interaction)) {
      return localizedEphemeral(interaction, "notForYou");
    }
    const removed = await deleteCredential(env.DB, guildId);
    log("info", "AllModels logged out from guild", { guildId });
    return interactionResponse(RESPONSE_UPDATE_MESSAGE, {
      content: removed
        ? localized(interaction, "loggedOut")
        : localized(interaction, "alreadyLoggedOut"),
      components: [],
    });
  }

  if (customId.startsWith(MODEL_AUTHOR_PREFIX)) {
    const userId = customId.slice(MODEL_AUTHOR_PREFIX.length);
    if (userId !== interactionUserId(interaction)) return localizedEphemeral(interaction, "notForYou");
    const author = selectedComponentValue(interaction);
    ctx.waitUntil(runModelsForAuthor(interaction, env, author));
    return deferredUpdate();
  }

  if (customId.startsWith(MODEL_SELECT_PREFIX)) {
    const ownerAndAuthor = customId.slice(MODEL_SELECT_PREFIX.length);
    const separator = ownerAndAuthor.indexOf(":");
    const userId = separator < 0 ? "" : ownerAndAuthor.slice(0, separator);
    const encodedAuthor = separator < 0 ? "" : ownerAndAuthor.slice(separator + 1);
    if (userId !== interactionUserId(interaction)) return localizedEphemeral(interaction, "notForYou");
    let author: string;
    try {
      author = decodeURIComponent(encodedAuthor);
    } catch {
      return localizedEphemeral(interaction, "pickerInvalid", COMMAND_PARAMS);
    }
    const model = selectedComponentValue(interaction);
    ctx.waitUntil(runModelSelection(interaction, env, author, model));
    return deferredUpdate();
  }
  return localizedEphemeral(interaction, "unsupported");
}

function handleModal(interaction: Interaction, env: Env, ctx: ExecutionContext): Response {
  const customId = interactionCustomId(interaction);
  if (customId === EMAIL_MODAL_ID) {
    ctx.waitUntil(runEmailSetup(interaction, env));
    return deferredEphemeral();
  }
  if (customId.startsWith(CODE_MODAL_PREFIX)) {
    ctx.waitUntil(runCodeVerification(interaction, env, customId.slice(CODE_MODAL_PREFIX.length)));
    return deferredEphemeral();
  }
  return localizedEphemeral(interaction, "unsupported");
}

async function runEmailSetup(interaction: Interaction, env: Env): Promise<void> {
  const token = requiredString(interaction, "token");
  const guildId = requiredString(interaction, "guild_id");
  const userId = interactionUserId(interaction);
  const locale = userLocale(interaction);
  const email = modalValue(interaction, "email").trim().toLowerCase();
  if (!isValidEmail(email)) {
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, { content: translate(locale, "invalidEmail") });
    return;
  }

  try {
    await requestSignupCode(env.ALLMODELS_BASE_URL, email);
    const pending = await savePendingSetup(env.DB, guildId, userId, email);
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "codeSent"),
      components: [{
        type: 1,
        components: [{
          type: 2,
          style: 1,
          label: translate(locale, "enterCode"),
          custom_id: `${CODE_BUTTON_PREFIX}${pending.id}`,
        }],
      }],
    });
  } catch (error) {
    log("warn", "Could not start AllModels setup", {
      error: errorName(error),
      status: error instanceof AllModelsError ? error.status : null,
      guildId,
    });
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "codeSendFailed"),
      components: [],
    });
  }
}

async function runCodeVerification(interaction: Interaction, env: Env, pendingId: string): Promise<void> {
  const token = requiredString(interaction, "token");
  const guildId = requiredString(interaction, "guild_id");
  const userId = interactionUserId(interaction);
  const locale = userLocale(interaction);
  const code = modalValue(interaction, "code").trim();
  if (!/^\d{6}$/.test(code)) {
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "invalidCode"),
    });
    return;
  }

  const pending = await getPendingSetup(env.DB, pendingId);
  if (!pending || pending.guildId !== guildId || pending.userId !== userId) {
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "setupExpired", COMMAND_PARAMS),
    });
    return;
  }

  try {
    const apiKey = await verifySignupCode(env.ALLMODELS_BASE_URL, pending.email, code);
    const encryptedApiKey = await encryptSecret(apiKey, env.BOT_ENCRYPTION_KEY);
    await completeSetup(env.DB, pending.id, guildId, userId, encryptedApiKey, serverLocale(interaction));
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "connected", {
        ...COMMAND_PARAMS,
        model: `\`${env.ALLMODELS_STT_MODEL}\``,
      }),
      components: [],
    });
    log("info", "AllModels configured for guild", { guildId });
  } catch (error) {
    log("warn", "Could not verify AllModels setup", {
      error: errorName(error),
      status: error instanceof AllModelsError ? error.status : null,
      guildId,
    });
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "codeVerifyFailed", COMMAND_PARAMS),
      components: [],
    });
  }
}

async function runStatus(interaction: Interaction, env: Env): Promise<void> {
  const token = requiredString(interaction, "token");
  const guildId = requiredString(interaction, "guild_id");
  const locale = userLocale(interaction);
  const encryptedApiKey = await getEncryptedApiKey(env.DB, guildId);
  if (!encryptedApiKey) {
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "notConnected", COMMAND_PARAMS),
    });
    return;
  }
  try {
    const apiKey = await decryptSecret(encryptedApiKey, env.BOT_ENCRYPTION_KEY);
    const balance = await getAccountBalance(env.ALLMODELS_BASE_URL, apiKey);
    const selectedModel = await getGuildSttModel(env.DB, guildId);
    const model = selectedModel ?? env.ALLMODELS_STT_MODEL;
    const defaultMarker = selectedModel ? "" : ` (${translate(locale, "defaultLabel")})`;
    const details = [
      translate(locale, "connectionActive"),
      translate(locale, "sttModelLine", { model, defaultMarker }),
      translate(locale, "accountStateLine", { state: balance.state }),
    ];
    if (balance.paidBalanceUsd !== null) {
      details.push(translate(locale, "paidBalanceLine", { amount: formatUsd(locale, balance.paidBalanceUsd) }));
    }
    if (balance.promotionalCredits !== null) {
      details.push(translate(locale, "promotionalBalanceLine", {
        amount: formatUsd(locale, balance.promotionalCredits / 1_000_000),
      }));
    }
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, { content: details.join("\n") });
  } catch (error) {
    log("warn", "AllModels status check failed", {
      error: errorName(error),
      status: error instanceof AllModelsError ? error.status : null,
      guildId,
    });
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "credentialInvalid", COMMAND_PARAMS),
    });
  }
}

async function runModelAuthors(interaction: Interaction, env: Env): Promise<void> {
  const token = requiredString(interaction, "token");
  const guildId = requiredString(interaction, "guild_id");
  const userId = interactionUserId(interaction);
  const locale = userLocale(interaction);
  if (!(await getEncryptedApiKey(env.DB, guildId))) {
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "signInFirst", COMMAND_PARAMS),
      components: [],
    });
    return;
  }

  try {
    const models = await listSttModels(env.ALLMODELS_BASE_URL);
    const authors = modelAuthors(models);
    if (authors.length === 0) {
      await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
        content: translate(locale, "noModels"),
        components: [],
      });
      return;
    }
    const selectedModel = await getGuildSttModel(env.DB, guildId);
    const currentModel = selectedModel ?? env.ALLMODELS_STT_MODEL;
    const visibleAuthors = authors.slice(0, MAX_SELECT_OPTIONS);
    const extra = authors.length > visibleAuthors.length
      ? ` ${translate(locale, "authorsTruncated", { visible: visibleAuthors.length, total: authors.length })}`
      : "";
    const defaultMarker = selectedModel ? "" : ` (${translate(locale, "defaultLabel")})`;
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "chooseAuthor", {
        model: `\`${currentModel}\``,
        defaultMarker,
        extra,
      }),
      components: [{
        type: 1,
        components: [{
          type: 3,
          custom_id: `${MODEL_AUTHOR_PREFIX}${userId}`,
          placeholder: translate(locale, "chooseAuthorPlaceholder"),
          min_values: 1,
          max_values: 1,
          options: visibleAuthors.map(({ author, count }) => ({
            label: author,
            value: author,
            description: translate(locale, "modelCount", { count }),
          })),
        }],
      }],
    });
  } catch (error) {
    await reportModelPickerError(interaction, env, error, "load the model authors");
  }
}

async function runModelsForAuthor(interaction: Interaction, env: Env, author: string): Promise<void> {
  const token = requiredString(interaction, "token");
  const guildId = requiredString(interaction, "guild_id");
  const locale = userLocale(interaction);
  if (!(await getEncryptedApiKey(env.DB, guildId))) {
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "signInFirst", COMMAND_PARAMS),
      components: [],
    });
    return;
  }

  try {
    const catalogue = await listSttModels(env.ALLMODELS_BASE_URL);
    const models = catalogue.filter((model) => model.author === author).slice(0, MAX_SELECT_OPTIONS);
    if (models.length === 0) {
      await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
        content: translate(locale, "authorNoModels", COMMAND_PARAMS),
        components: [],
      });
      return;
    }
    const currentModel = await getGuildSttModel(env.DB, guildId) ?? env.ALLMODELS_STT_MODEL;
    const customId = `${MODEL_SELECT_PREFIX}${interactionUserId(interaction)}:${encodeURIComponent(author)}`;
    if (customId.length > 100) throw new Error("Model author identifier is too long for Discord");
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "chooseModel", {
        author: `**${escapeDiscord(author)}**`,
        model: `\`${currentModel}\``,
      }),
      components: [{
        type: 1,
        components: [{
          type: 3,
          custom_id: customId,
          placeholder: translate(locale, "chooseModelPlaceholder"),
          min_values: 1,
          max_values: 1,
          options: models.map((model) => ({
            label: model.name,
            value: model.id,
            description: truncate(
              translate(locale, "providers", {
                providers: model.providers.filter((provider) => provider.synchronous)
                  .map((provider) => provider.id).join(", "),
              }),
              100,
            ),
            default: model.id === currentModel,
          })),
        }],
      }],
    });
  } catch (error) {
    await reportModelPickerError(interaction, env, error, "load that author's models");
  }
}

async function runModelSelection(
  interaction: Interaction,
  env: Env,
  author: string,
  selectedModel: string,
): Promise<void> {
  const token = requiredString(interaction, "token");
  const guildId = requiredString(interaction, "guild_id");
  const locale = userLocale(interaction);
  try {
    const models = await listSttModels(env.ALLMODELS_BASE_URL);
    const model = models.find((candidate) => candidate.author === author && candidate.id === selectedModel);
    if (!model) {
      await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
        content: translate(locale, "modelUnavailable", COMMAND_PARAMS),
        components: [],
      });
      return;
    }
    if (!(await setGuildSttModel(env.DB, guildId, model.id))) {
      await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
        content: translate(locale, "signInFirst", COMMAND_PARAMS),
        components: [],
      });
      return;
    }
    log("info", "Guild speech-to-text model changed", { guildId, model: model.id });
    await editOriginalInteraction(env.DISCORD_APPLICATION_ID, token, {
      content: translate(locale, "modelSet", { model: `\`${model.id}\`` }),
      components: [],
    });
  } catch (error) {
    await reportModelPickerError(interaction, env, error, "save that model");
  }
}

async function reportModelPickerError(
  interaction: Interaction,
  env: Env,
  error: unknown,
  action: string,
): Promise<void> {
  const guildId = requiredString(interaction, "guild_id");
  log("warn", "Model picker failed", {
    error: errorName(error),
    status: error instanceof AllModelsError ? error.status : null,
    guildId,
    action,
  });
  await editOriginalInteraction(env.DISCORD_APPLICATION_ID, requiredString(interaction, "token"), {
    content: localized(interaction, "modelOperationFailed", COMMAND_PARAMS),
    components: [],
  });
}

function modelAuthors(models: SttModel[]): Array<{ author: string; count: number }> {
  const counts = new Map<string, number>();
  for (const model of models) counts.set(model.author, (counts.get(model.author) ?? 0) + 1);
  return [...counts]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([author, count]) => ({ author, count }));
}

function emailModal(locale: DiscordLocale): Response {
  return interactionResponse(RESPONSE_MODAL, {
    custom_id: EMAIL_MODAL_ID,
    title: translate(locale, "emailTitle"),
    components: [{
      type: 1,
      components: [{
        type: 4,
        custom_id: "email",
        label: translate(locale, "emailLabel"),
        style: 1,
        required: true,
        max_length: 254,
        placeholder: "owner@example.com",
      }],
    }],
  });
}

function codeModal(locale: DiscordLocale, pendingId: string): Response {
  return interactionResponse(RESPONSE_MODAL, {
    custom_id: `${CODE_MODAL_PREFIX}${pendingId}`,
    title: translate(locale, "codeTitle"),
    components: [{
      type: 1,
      components: [{
        type: 4,
        custom_id: "code",
        label: translate(locale, "codeLabel"),
        style: 1,
        required: true,
        min_length: 6,
        max_length: 6,
        placeholder: "123456",
      }],
    }],
  });
}

function getCommandName(interaction: Interaction): string | null {
  const data = recordField(interaction, "data");
  return data && typeof data.name === "string" ? data.name : null;
}

function getSubcommand(interaction: Interaction): string | null {
  const data = recordField(interaction, "data");
  const options = data?.options;
  if (!Array.isArray(options) || !isRecord(options[0])) return null;
  return typeof options[0].name === "string" ? options[0].name : null;
}

function selectedComponentValue(interaction: Interaction): string {
  const data = recordField(interaction, "data");
  const value = data && Array.isArray(data.values) ? data.values[0] : null;
  if (typeof value !== "string" || value.length === 0) throw new Error("Interaction has no selected value");
  return value;
}

function modalValue(interaction: Interaction, customId: string): string {
  const data = recordField(interaction, "data");
  if (!data || !Array.isArray(data.components)) return "";
  for (const row of data.components) {
    if (!isRecord(row) || !Array.isArray(row.components)) continue;
    for (const component of row.components) {
      if (isRecord(component) && component.custom_id === customId && typeof component.value === "string") {
        return component.value;
      }
    }
  }
  return "";
}

function interactionCustomId(interaction: Interaction): string {
  const data = recordField(interaction, "data");
  return data && typeof data.custom_id === "string" ? data.custom_id : "";
}

function interactionUserId(interaction: Interaction): string {
  const member = recordField(interaction, "member");
  const user = member ? recordField(member, "user") : null;
  if (!user || typeof user.id !== "string") throw new Error("Interaction has no guild user");
  return user.id;
}

function isManagerInteraction(interaction: Interaction): boolean {
  const member = recordField(interaction, "member");
  if (!member || typeof member.permissions !== "string" || typeof interaction.guild_id !== "string") return false;
  try {
    return (BigInt(member.permissions) & MANAGE_GUILD) === MANAGE_GUILD;
  } catch {
    return false;
  }
}

function isValidEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function escapeDiscord(value: string): string {
  return value.replace(/([\\*_~`|>])/g, "\\$1");
}

function truncate(value: string, length: number): string {
  return value.length <= length ? value : `${value.slice(0, length - 1)}…`;
}

function deferredEphemeral(): Response {
  return interactionResponse(RESPONSE_DEFERRED_MESSAGE, { flags: EPHEMERAL });
}

function deferredUpdate(): Response {
  return interactionResponse(RESPONSE_DEFERRED_UPDATE);
}

function ephemeralMessage(content: string): Response {
  return interactionResponse(RESPONSE_MESSAGE, { content, flags: EPHEMERAL });
}

function localized(
  interaction: Interaction,
  key: MessageKey,
  params: Readonly<Record<string, string | number>> = {},
): string {
  return translate(userLocale(interaction), key, params);
}

function localizedEphemeral(
  interaction: Interaction,
  key: MessageKey,
  params: Readonly<Record<string, string | number>> = {},
): Response {
  return ephemeralMessage(localized(interaction, key, params));
}

function userLocale(interaction: Interaction): DiscordLocale {
  return normalizeLocale(interaction.locale);
}

function serverLocale(interaction: Interaction): DiscordLocale {
  return normalizeLocale(interaction.guild_locale ?? interaction.locale);
}

function interactionResponse(type: number, data?: Record<string, unknown>): Response {
  return json(data ? { type, data } : { type });
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

function recordField(record: Record<string, unknown>, key: string): Record<string, unknown> | null {
  return isRecord(record[key]) ? record[key] : null;
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  return typeof record[key] === "string" ? record[key] : null;
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = stringField(record, key);
  if (!value) throw new Error(`Interaction is missing ${key}`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
