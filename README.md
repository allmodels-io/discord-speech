# Discord Speech — Automatic Voice Message Transcription

<p align="center">
  <img src="./assets/discord-speech-banner.svg" alt="AllModels and Discord — Voice messages, now readable" width="100%">
</p>

<p align="center">
  <a href="https://discord.com/oauth2/authorize?client_id=1537727218338496573">
    <img src="https://img.shields.io/badge/ADD%20TO%20DISCORD-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Add Discord Speech to your server" height="56">
  </a>
</p>

<p align="center"><strong>An open-source Discord speech-to-text bot powered by AllModels.</strong></p>

<p align="center">Turn every Discord voice message into a readable text reply—automatically.</p>

## Automatic Discord voice message transcription

Discord Speech is a Discord transcription bot that converts voice notes and voice messages into text. Voice messages are convenient to send, but they are not always convenient to hear. You might be in a meeting, on a train, using Discord without headphones, or simply trying to catch up quickly.

Discord Speech listens for voice messages posted in your server and replies with a written transcript. There is nothing new for members to learn: they send voice messages exactly as they do today, and the bot makes them readable for everyone else.

## See it work

1. Someone posts a voice message.
2. The bot reacts with 🎙️ so everyone knows it is working.
3. A readable transcript appears as a reply to the original message.

That is it. No special recording command and no need to invite the bot into a voice channel.

<p align="center">
  <img src="./assets/discord-speech-demo.png" alt="Discord Speech automatically transcribes a Discord voice message into a readable text reply" width="100%">
</p>

## Get started in a minute

1. **[Add Discord Speech to your server](https://discord.com/oauth2/authorize?client_id=1537727218338496573).**
2. A server administrator runs `/speech setup`.
3. Enter the email address for the AllModels account your server will use.
4. Enter the verification code sent by AllModels.
5. Post a voice message and watch the transcript appear.

Once setup is complete, Discord Speech works automatically in every channel it can access.

## Made for real communities

- **Catch up faster.** Skim voice messages instead of playing them one by one.
- **Read messages anywhere.** Follow conversations in quiet rooms, busy places, or without headphones.
- **Make voice messages more accessible.** Give more members a comfortable way to participate.
- **Find conversations later.** Transcripts become regular Discord replies that are easy to revisit.
- **Welcome international communities.** The bot's menus and messages follow Discord's supported languages.
- **Choose your transcription model.** Server administrators can browse multilingual speech-to-text models with `/speech model`.

Discord Speech starts with `assemblyai/universal-3-5-pro-preview` by default. Your server can choose another available model at any time.

## Simple controls

| Command | What it does |
| --- | --- |
| `/speech setup` | Connects your server to an AllModels account |
| `/speech status` | Confirms the connection and shows the current model |
| `/speech model` | Lets an administrator choose a speech-to-text model |
| `/speech logout` | Disconnects the account and stops new transcriptions |

Only members who can manage the server can change these settings.

## Your conversations stay yours

Voice messages are sent to AllModels only to create the requested transcript. Discord Speech does not keep copies of the audio or transcript.

Your server's AllModels credential is encrypted. Running `/speech logout` deletes the connected credential and saved model choice.

## Frequently asked questions

### Do I need to add the bot to every channel?

No. Add it to the server once. It will work in every channel where it has permission to view messages and reply. Your existing channel permission settings still apply.

### Does it listen to live voice channels?

No. Discord Speech only transcribes voice messages that people post in text channels. It never joins voice calls.

### Which languages can it transcribe?

That depends on the speech-to-text model selected by your server. Use `/speech model` to browse the available multilingual models.

### Does it use my AllModels account?

Each Discord server connects an AllModels account during setup. Transcription usage and any associated charges belong to that account.

### Can I turn it off?

Yes. Run `/speech logout` to disconnect the server and stop processing new voice messages.

<p align="center">
  <a href="https://discord.com/oauth2/authorize?client_id=1537727218338496573">
    <img src="https://img.shields.io/badge/ADD%20TO%20DISCORD-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Add Discord Speech to your server" height="56">
  </a>
</p>

<p align="center"><sub>Discord is a trademark of Discord Inc. Discord Speech is created by AllModels and is not sponsored or endorsed by Discord.</sub></p>
