import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

process.env.DISCORD_APPLICATION_ID ??= "test-application";
process.env.DISCORD_PUBLIC_KEY ??= "00".repeat(32);
process.env.DISCORD_TOKEN ??= "test-token";
process.env.BOT_ENCRYPTION_KEY ??= btoa("0123456789abcdef0123456789abcdef");

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          DISCORD_APPLICATION_ID: "test-application",
          DISCORD_PUBLIC_KEY: "00".repeat(32),
          DISCORD_TOKEN: "test-token",
          BOT_ENCRYPTION_KEY: btoa("0123456789abcdef0123456789abcdef"),
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
        },
      },
    })),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
