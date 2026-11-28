import Fastify, { type FastifyBaseLogger, type FastifyInstance, type RawServerDefault } from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Provider } from "../core/provider.ts";
import { rebuildViewsFromOtherProvider } from "./ingest.ts";
import { createProviderBPoller } from "./poll-provider-b.ts";
import { registerReadRoutes } from "./read-routes.ts";
import { registerWebhookRoutes } from "./webhook-routes.ts";

export type Http = FastifyInstance<RawServerDefault, any, any, FastifyBaseLogger, ZodTypeProvider>;

export const aggregatorDefaults = {
  providerBUrl: "http://localhost:4002",
  pollIntervalMs: 2000,
  primaryProvider: "provider-a",
} as const;

export type AggregatorOptions = {
  databaseUrl: string;
  providerBUrl?: string;
  primaryProvider?: Provider;
};

export function createAggregator(options: AggregatorOptions) {
  const db = drizzle(options.databaseUrl, { casing: "snake_case" });
  const http = Fastify({ bodyLimit: 64 * 1024 }).withTypeProvider<ZodTypeProvider>();
  http.setValidatorCompiler(validatorCompiler);
  http.setSerializerCompiler(serializerCompiler);

  http.get("/health", async () => ({ ok: true }));
  const primaryProvider = options.primaryProvider ?? aggregatorDefaults.primaryProvider;
  // Before the first request: a view still built from the previous primary provider is rebuilt (ADR 0004 lock).
  // If the database is down this only logs; such a view is rebuilt on the next applied update instead.
  http.addHook("onReady", () =>
    rebuildViewsFromOtherProvider(db, primaryProvider).catch((err) => console.error("view rebuild failed", err)),
  );
  registerReadRoutes(http, db, primaryProvider);
  registerWebhookRoutes(http, db, primaryProvider);

  return {
    http,
    /** One poll tick against Provider B; resolves to the number of consecutive failed ticks. */
    pollOnce: createProviderBPoller(db, primaryProvider, options.providerBUrl ?? aggregatorDefaults.providerBUrl),
    close: async () => {
      await http.close();
      await db.$client.end();
    },
  };
}
