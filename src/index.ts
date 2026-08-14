import { cleanupDatabase } from "./db.js";
import { DiscordGatewayShard, gatewayStatuses, reconcileGatewayShards } from "./gateway.js";
import { handleDiscordInteraction } from "./interactions.js";
import { errorName, log } from "./log.js";
import { handleTranscriptionBatch } from "./transcription.js";

export { DiscordGatewayShard };

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (request.method === "POST" && url.pathname === "/discord/interactions") {
        return await handleDiscordInteraction(request, env, ctx);
      }
      if (request.method === "GET" && url.pathname === "/healthz") {
        return Response.json({ ok: true });
      }
      if (request.method === "GET" && url.pathname === "/readyz") {
        const statuses = await gatewayStatuses(env);
        const ready = statuses.length > 0 && statuses.every((status) => status.ready);
        return Response.json(
          { ok: ready, shards: statuses.length, readyShards: statuses.filter((status) => status.ready).length },
          { status: ready ? 200 : 503 },
        );
      }
      return new Response("Not Found", { status: 404 });
    } catch (error) {
      log("error", "Worker request failed", {
        error: errorName(error),
        method: request.method,
        path: url.pathname,
      });
      return Response.json({ error: "Internal Server Error" }, { status: 500 });
    }
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const results = await Promise.allSettled([
      reconcileGatewayShards(env),
      cleanupDatabase(env.DB),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        log("error", "Scheduled maintenance failed", { error: errorName(result.reason) });
      }
    }
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    await handleTranscriptionBatch(batch, env);
  },
} satisfies ExportedHandler<Env>;
