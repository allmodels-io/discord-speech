import { commandDescriptionLocalizations } from "./i18n.js";

const MANAGE_GUILD_PERMISSION = "32";

export const discordCommands = [
  {
    name: "speech",
    description: "Configure automatic voice-message transcription",
    description_localizations: commandDescriptionLocalizations("commandDescription"),
    type: 1,
    default_member_permissions: MANAGE_GUILD_PERMISSION,
    dm_permission: false,
    options: [
      {
        type: 1,
        name: "setup",
        description: "Connect an AllModels.io account with a private email-code flow",
        description_localizations: commandDescriptionLocalizations("setupDescription"),
      },
      {
        type: 1,
        name: "status",
        description: "Check this server's AllModels.io connection",
        description_localizations: commandDescriptionLocalizations("statusDescription"),
      },
      {
        type: 1,
        name: "model",
        description: "Choose the speech-to-text model for this server",
        description_localizations: commandDescriptionLocalizations("modelDescription"),
      },
      {
        type: 1,
        name: "logout",
        description: "Delete this server's stored AllModels.io sign-in",
        description_localizations: commandDescriptionLocalizations("logoutDescription"),
      },
    ],
  },
] as const;
