import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { FastifyError } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { ballFields, snapshotFields, storableBody, type Provider } from "../core/provider.ts";
import { ingest, recordRejected } from "./ingest.ts";
import type { Http } from "./create-aggregator.ts";

export const providerADelivery = z.object({
  provider: z.literal("provider-a"),
  deliveryId: z.string().min(1),
  occurredAt: z.iso.datetime(),
  providerMatchId: z.string().min(1),
  snapshot: snapshotFields.optional(),
  commentary: ballFields.optional(),
});

const part = z.enum(["applied", "stale", "absent"]);
const error = z.object({ error: z.string() });

// Postgres unreachable, restarting or full: the provider should retry. Anything else is a bug a retry will not fix.
const unavailableCodes =
  /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|EPIPE|08\w{3}|57P0[123]|53300)$/;

function isDatabaseUnavailable(err: unknown): boolean {
  for (let cause = err; cause instanceof Error; cause = cause.cause) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string" && unavailableCodes.test(code)) return true;
    if (/^Connection terminated/.test(cause.message)) return true;
  }
  return false;
}

export function registerWebhookRoutes(http: Http, db: NodePgDatabase, primaryProvider: Provider) {
  // Every body arrives as text, whatever its content type, so anything that is not a valid delivery is stored
  // as rejected. A body over the 64 KB limit never reaches the handler: the error handler stores a marker for it.
  http.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "string" }, (_req, text, done) => done(null, text));
    scope.setErrorHandler<FastifyError>(async (err, req) => {
      if (err.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
        const contentLength = req.headers["content-length"] ?? null;
        await recordRejected(db, {
          provider: "provider-a",
          kind: "delivery",
          body: { error: "body too large", contentLength },
        }).catch((storeErr) => req.log.error(storeErr));
      }
      throw err; // the default handler answers, 413 for a body too large
    });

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
          const parsed = storableBody.pipe(providerADelivery).safeParse(body);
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
