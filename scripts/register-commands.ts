import { discordCommands } from "../src/commands.js";
import { registerDiscordCommands } from "../src/discord-api.js";

const applicationId = requiredAny("DISCORD_APPLICATION_ID", "APPLICATION_ID");
const token = requiredAny("DISCORD_TOKEN", "BOT_TOKEN");
const guildId = process.env.DISCORD_GUILD_ID || undefined;

await registerDiscordCommands(applicationId, token, discordCommands, guildId);
process.stdout.write(`Registered ${discordCommands.length} command(s) ${guildId ? `in guild ${guildId}` : "globally"}.\n`);

function requiredAny(...names: string[]): string {
  for (const name of names) {
    const value = process.env[name];
    if (value) return value;
  }
  throw new Error(`Missing one of: ${names.join(", ")}`);
}
