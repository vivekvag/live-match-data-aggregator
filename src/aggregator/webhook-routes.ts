import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Provider } from "../core/provider.ts";
import { ingest, recordRejected } from "./ingest.ts";
import type { Http } from "./read-routes.ts";

const count = z.number().int().nonnegative();
const counter = z.number().int().positive();

export const providerADelivery = z.object({
  provider: z.literal("provider-a"),
  deliveryId: z.string().min(1),
  occurredAt: z.iso.datetime(),
  providerMatchId: z.string().min(1),
  snapshot: z
    .object({
      sequence: counter,
      revision: counter,
      status: z.enum(["scheduled", "live", "innings_break", "completed", "abandoned"]),
      innings: counter,
      runs: count,
      wickets: count,
      overs: z.string(),
    })
    .optional(),
  commentary: z
    .object({
      ballId: z.string().min(1),
      sequence: counter,
      revision: counter,
      innings: counter,
      over: count,
      ball: count,
      text: z.string().max(2000),
    })
    .optional(),
});

const part = z.enum(["applied", "stale", "absent"]);
const error = z.object({ error: z.string() });

// Postgres unreachable, restarting or full: the provider should retry. Anything else is a bug a retry will not fix.
const unavailableCodes = /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|EPIPE|08\w{3}|57P0[123]|53300)$/;

function isDatabaseUnavailable(err: unknown): boolean {
  for (let cause = err; cause instanceof Error; cause = cause.cause) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string" && unavailableCodes.test(code)) return true;
    if (/^Connection terminated/.test(cause.message)) return true;
  }
  return false;
}

export function registerWebhookRoutes(http: Http, db: NodePgDatabase, primaryProvider: Provider) {
  // The body arrives as text so a non-JSON body can be stored as rejected instead of being dropped by Fastify.
  http.register(async (scope) => {
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser("application/json", { parseAs: "string" }, (_req, text, done) => done(null, text));

    scope.withTypeProvider<ZodTypeProvider>().post(
      "/webhooks/provider-a",
      {
        schema: {
          body: z.string(),
          response: {
            200: z.union([z.object({ duplicate: z.literal(true) }), z.object({ snapshot: part, ball: part })]),
            400: error,
            404: error,
            500: error,
            503: error,
          },
        },
      },
      async (req, reply) => {
        try {
          let body: unknown;
          try {
            body = JSON.parse(req.body);
          } catch {
            await recordRejected(db, { provider: "provider-a", kind: "delivery", body: req.body });
            return reply.code(400).send({ error: "body is not JSON" });
          }
          const parsed = providerADelivery.safeParse(body);
          if (!parsed.success) {
            const deliveryId = (body as { deliveryId?: unknown } | null)?.deliveryId;
            await recordRejected(db, {
              provider: "provider-a",
              kind: "delivery",
              deliveryId: typeof deliveryId === "string" ? deliveryId : undefined,
              body,
            });
            return reply.code(400).send({ error: z.prettifyError(parsed.error) });
          }
          const delivery = parsed.data;
          const outcome = await ingest(db, primaryProvider, {
            provider: "provider-a",
            kind: "delivery",
            providerMatchId: delivery.providerMatchId,
            deliveryId: delivery.deliveryId,
            body,
            snapshot: delivery.snapshot && { ...delivery.snapshot, occurredAt: delivery.occurredAt },
            balls: delivery.commentary && [{ ...delivery.commentary, occurredAt: delivery.occurredAt }],
          });
          if (outcome.kind === "unknown-match") return reply.code(404).send({ error: "unknown provider match id" });
          if (outcome.kind === "duplicate") return { duplicate: true as const };
          return { snapshot: outcome.snapshot, ball: outcome.ball };
        } catch (err) {
          req.log.error(err);
          // 503 tells the provider to retry; the delivery id keeps retries safe.
          if (isDatabaseUnavailable(err)) return reply.code(503).send({ error: "storage unavailable, retry later" });
          return reply.code(500).send({ error: "internal error" });
        }
      },
    );
  });
}
