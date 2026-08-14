export interface PendingSetup {
  id: string;
  guildId: string;
  userId: string;
  email: string;
  expiresAt: number;
}

export interface VoiceMessageJob {
  messageId: string;
  channelId: string;
  guildId: string;
  attachment: {
    url: string;
    filename: string;
    contentType: string;
    size: number;
    durationSeconds: number | null;
  };
}

export interface ClaimedJob {
  attempts: number;
  chunksSent: number;
}

export interface GatewayBotInfo {
  url: string;
  shards: number;
  sessionStartLimit: {
    maxConcurrency: number;
  };
}

export interface GatewayStatus {
  shardId: number;
  shardCount: number;
  connected: boolean;
  ready: boolean;
  sequence: number | null;
  sessionIdPresent: boolean;
}
