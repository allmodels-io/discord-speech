const MANAGE_GUILD_PERMISSION = "32";

export const discordCommands = [
  {
    name: "speech",
    description: "Configure automatic voice-message transcription",
    type: 1,
    default_member_permissions: MANAGE_GUILD_PERMISSION,
    dm_permission: false,
    options: [
      {
        type: 1,
        name: "setup",
        description: "Connect an AllModels.io account with a private email-code flow",
      },
      {
        type: 1,
        name: "status",
        description: "Check this server's AllModels connection",
      },
      {
        type: 1,
        name: "model",
        description: "Choose the speech-to-text model for this server",
      },
      {
        type: 1,
        name: "logout",
        description: "Delete this server's stored AllModels sign-in",
      },
    ],
  },
] as const;
