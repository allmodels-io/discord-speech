# AllModels Discord Voice Transcriber

A public-install Discord bot that replies to Discord voice messages with an [AllModels.io](https://allmodels.io/) transcript. It is Cloudflare-native: there is no always-on VM, Docker container, or PostgreSQL server to operate.

The bot does not join voice channels and does not perform text-to-speech.

## User experience

1. A member with **Manage Server** runs `/speech setup`.
2. Discord opens a private modal for the AllModels account email.
3. AllModels emails a six-digit code. The manager enters it in a second private modal within five minutes.
4. The Worker encrypts the returned API key and stores it for that Discord server in D1.
5. The manager runs `/speech model`, chooses a model author, then chooses a synchronous STT model.
6. New Discord voice messages receive a transcript reply automatically using that server's selected model.

Each Discord server connects its own AllModels account. `/speech status` validates the connection and shows the active model. `/speech logout` permanently deletes the stored credential and model selection.

The command descriptions, setup flow, buttons, status output, and errors are localized for all Discord-supported locales. Interaction responses follow the invoking user's Discord locale. Automatic messages use the server locale stored during setup or the most recent `/speech` interaction. Command identifiers remain `/speech setup`, `/speech status`, `/speech model`, and `/speech logout` in every locale.

Localization does not alter speech-to-text behavior: transcripts are returned exactly as produced by the selected model, and the model picker continues to show every synchronous multilingual model in the public AllModels catalogue.

## Cloudflare architecture

- **Worker HTTP handler:** verifies Discord interaction signatures and implements setup, status, logout, and interactive model-selection flows.
- **Durable Objects:** one object owns each Discord Gateway shard and its long-lived WebSocket, heartbeats, sequence number, and resumable session state.
- **D1:** stores encrypted guild credentials, each server's Discord locale, short-lived setup records, transcription job leases, and small runtime configuration records.
- **Queues:** moves voice-message processing off the Gateway path and supplies retries, backoff, and a dead-letter queue.
- **Cron trigger:** reconciles the recommended Discord shard count every minute and removes expired D1 records.

The Durable Object count is based on Discord Gateway shards, not customers. A small bot normally has one active Gateway object even if it serves many Discord servers. Because an outgoing Discord WebSocket cannot hibernate, that object remains active and incurs Durable Object duration charges while connected.

## Discord application setup

Create an application in the [Discord Developer Portal](https://discord.com/developers/applications), add a bot, and collect:

- Application ID
- Interactions public key
- Bot token

On the **Bot** page, enable the privileged **Message Content Intent**. Discord classifies message attachments as message content; without this intent, voice-message attachments are omitted. A verified public app must also obtain Discord approval for the intent.

On the **Installation** page:

- Enable **Guild Install**.
- Add the `bot` and `applications.commands` scopes.
- Request **View Channels**, **Send Messages**, **Read Message History**, and **Add Reactions**.
- Enable public installation when the app is ready for general use.

An installation link can also be constructed by replacing `APPLICATION_ID`:

```text
https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&permissions=68672&integration_type=0&scope=bot+applications.commands
```

Channel permission overrides still apply, so the bot needs access in every channel where it should transcribe.
When a configured server sends a voice message, the bot immediately adds a `🎙️` reaction before processing the transcription queue.

## Deploy to Cloudflare

Requirements: Node.js 22+, a Cloudflare account with Workers enabled, and Wrangler authentication.

```bash
npm install
npx wrangler login
```

Create D1 and let Wrangler insert its account-specific ID into `wrangler.jsonc`:

```bash
npx wrangler d1 create discord-speech --binding DB --update-config
```

Create the work and dead-letter queues:

```bash
npx wrangler queues create discord-speech-transcriptions
npx wrangler queues create discord-speech-transcriptions-dlq
```

Generate a 32-byte credential-encryption key, then enter all four secrets interactively. Keep a secure backup of the encryption key; losing it makes existing guild credentials unrecoverable.

```bash
openssl rand -base64 32
npx wrangler secret put DISCORD_APPLICATION_ID
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_TOKEN
npx wrangler secret put BOT_ENCRYPTION_KEY
```

Apply the D1 schema and deploy:

```bash
npm run db:migrate:remote
npm run deploy
```

Set the Discord application's **Interactions Endpoint URL** to:

```text
https://YOUR-WORKER.workers.dev/discord/interactions
```

Register the slash commands. The script loads `.env.discord` and `.dev.vars` when present; alternatively, provide the application ID and token through the process environment.

```bash
cp .dev.vars.example .dev.vars
# Fill DISCORD_APPLICATION_ID and DISCORD_TOKEN, then:
npm run register-commands
```

Set `DISCORD_GUILD_ID` in the environment for immediate registration in one development server. Omit it to register globally. The cron trigger starts the Discord Gateway shards within about one minute of deployment.

Wrangler can also provision declared D1 and Queue resources automatically on deployment. The explicit creation commands above make the production setup order predictable and allow the D1 migration to run before the Worker begins handling traffic.

## Local development

Copy the local secret template and fill all values:

```bash
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

`wrangler dev` uses local D1, Queue, and Durable Object implementations. A public HTTPS tunnel is required if Discord needs to call a locally running interactions endpoint.

## Configuration

Secret values are entered with `wrangler secret put` in production and placed in `.dev.vars` locally.

| Binding or variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DISCORD_TOKEN` | yes | — | Discord bot token |
| `DISCORD_APPLICATION_ID` | yes | — | Discord application ID |
| `DISCORD_PUBLIC_KEY` | yes | — | Verifies interaction requests |
| `BOT_ENCRYPTION_KEY` | yes | — | Exactly 32 random bytes, base64 encoded |
| `DB` | yes | — | D1 database binding |
| `DISCORD_GATEWAY` | yes | — | Gateway shard Durable Object namespace |
| `TRANSCRIPTION_QUEUE` | yes | — | Queue producer binding |
| `ALLMODELS_BASE_URL` | yes | `https://api.allmodels.io` | AllModels API origin |
| `ALLMODELS_STT_MODEL` | yes | `assemblyai/universal-3-5-pro-preview` | Default STT model until a server chooses one with `/speech model` |
| `GATEWAY_SHARD_COUNT` | yes | `auto` | Discord recommended shard count, or an explicit positive integer |
| `MAX_AUDIO_BYTES` | yes | `26214400` | Maximum downloaded voice-message size |
| `MAX_AUDIO_DURATION_SECONDS` | yes | `1200` | Maximum voice-message duration |

`/speech model` reads the public AllModels `GET /v1/models` catalogue, shows model authors, then stores the selected synchronous STT model per Discord server in D1.

## Security and data handling

- AllModels API keys are encrypted with AES-256-GCM before D1 storage. The master key is a Cloudflare Worker secret.
- Discord interactions are verified with Ed25519 before their bodies are parsed or acted on.
- Verification emails are stored only in five-minute setup records. Verification codes are never stored.
- Audio is bounded, streamed from Discord to AllModels, and never written to D1 or Durable Object storage.
- Transcripts are sent directly to Discord and are not retained by the bot.
- D1 stores the server locale, message IDs, and job status for localization and deduplication; cleanup removes job records after 30 days.
- Queue payloads contain Discord attachment URLs and message metadata while a job is pending or retrying.
- Logs contain operational IDs and status codes, never API keys, emails, codes, audio, transcripts, or upstream response bodies.
- Replies disable mention parsing, so transcript text cannot trigger `@everyone`, role, or user notifications.
- Reply requests use Discord-enforced nonces, reducing duplicate messages after ambiguous network or database failures.

## Operations

- `GET /healthz` reports that the Worker is serving requests.
- `GET /readyz` returns `200` only when all configured Discord Gateway shards are ready; it returns `503` during startup or a Gateway outage.
- Failed transcription jobs retry with backoff. Permanent failures and exhausted retries receive a user-facing Discord reply and are acknowledged. Queue-level failures can land in `discord-speech-transcriptions-dlq`.
- The Gateway session ID and sequence are persisted in each Durable Object so a restarted object can attempt Discord session resume.
- Shards use Discord's recommended count from `GET /gateway/bot` unless `GATEWAY_SHARD_COUNT` overrides it.

## Quality checks

```bash
npm run check
npm test
npm run deploy:dry-run
```

The tests run inside Cloudflare's Workers runtime with isolated local D1 and Durable Object storage.

## AllModels API flow

- `POST /account/agent-signup` sends the email code.
- `POST /account/agent-signup/verify` exchanges the code for an API key.
- `GET /account/balance` powers `/speech status`.
- `GET /v1/models` powers the public `/speech model` author and model picker.
- `POST /oai/audio/transcriptions` streams each Discord voice message to the configured model.

These routes implement the AllModels agentic setup and speech-to-text flow; there is no text-to-speech path in this version.
