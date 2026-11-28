import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Provider } from "../core/provider.ts";
import { createProviderBPoller } from "./poll-provider-b.ts";
import { registerReadRoutes } from "./read-routes.ts";
import { registerWebhookRoutes } from "./webhook-routes.ts";

export type AggregatorOptions = {
  databaseUrl: string;
  providerBUrl?: string;
  pollIntervalMs?: number;
  primaryProvider?: Provider;
};

export function createAggregator(options: AggregatorOptions) {
  const db = drizzle(options.databaseUrl, { casing: "snake_case" });
  const http = Fastify().withTypeProvider<ZodTypeProvider>();
  http.setValidatorCompiler(validatorCompiler);
  http.setSerializerCompiler(serializerCompiler);

  http.get("/health", async () => ({ ok: true }));
  const primaryProvider = options.primaryProvider ?? "provider-a";
  registerReadRoutes(http, db, primaryProvider);
  registerWebhookRoutes(http, db, primaryProvider);

  const poller = createProviderBPoller(
    db,
    primaryProvider,
    options.providerBUrl ?? "http://localhost:4002",
    options.pollIntervalMs ?? 2000,
  );

  return {
    http,
    /** One poll tick against Provider B. */
    pollOnce: poller.pollOnce,
    /** Delay before the next tick: the poll interval, or the backoff after a failed tick. */
    nextPollDelayMs: poller.nextDelayMs,
    close: async () => {
      await http.close();
      await db.$client.end();
    },
  };
}
