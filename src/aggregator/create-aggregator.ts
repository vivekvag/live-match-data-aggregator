import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Provider } from "../core/provider.ts";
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

  return {
    http,
    // ponytail: no-op until the Provider B poller lands (ticket 06)
    pollOnce: async () => {},
    close: async () => {
      await http.close();
      await db.$client.end();
    },
  };
}
