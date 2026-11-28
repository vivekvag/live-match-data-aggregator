import type { NodePgDatabase } from "drizzle-orm/node-postgres";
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
      text: z.string(),
    })
    .optional(),
});

const part = z.enum(["applied", "stale", "absent"]);
const error = z.object({ error: z.string() });

export function registerWebhookRoutes(http: Http, db: NodePgDatabase, primaryProvider: Provider) {
  http.post(
    "/webhooks/provider-a",
    {
      schema: {
        response: {
          200: z.union([z.object({ duplicate: z.literal(true) }), z.object({ snapshot: part, ball: part })]),
          400: error,
          404: error,
          503: error,
        },
      },
    },
    async (req, reply) => {
      try {
        const parsed = providerADelivery.safeParse(req.body);
        if (!parsed.success) {
          const deliveryId = (req.body as { deliveryId?: unknown } | null)?.deliveryId;
          await recordRejected(db, {
            provider: "provider-a",
            kind: "delivery",
            deliveryId: typeof deliveryId === "string" ? deliveryId : undefined,
            body: req.body ?? null,
          });
          return reply.code(400).send({ error: z.prettifyError(parsed.error) });
        }
        const d = parsed.data;
        const result = await ingest(db, primaryProvider, {
          provider: "provider-a",
          kind: "delivery",
          providerMatchId: d.providerMatchId,
          deliveryId: d.deliveryId,
          body: req.body,
          snapshot: d.snapshot && { ...d.snapshot, occurredAt: d.occurredAt },
          balls: d.commentary && [{ ...d.commentary, occurredAt: d.occurredAt }],
        });
        if (result.kind === "unknown-match") return reply.code(404).send({ error: "unknown provider match id" });
        if (result.kind === "duplicate") return { duplicate: true as const };
        return { snapshot: result.snapshot, ball: result.ball };
      } catch (err) {
        // ponytail: any storage failure is a 503 so the provider retries; the delivery id keeps retries safe
        req.log.error(err);
        return reply.code(503).send({ error: "storage unavailable, retry later" });
      }
    },
  );
}
