import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { FastifyInstance, FastifyBaseLogger, RawServerDefault } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { providers, type Provider } from "../core/provider.ts";
import { clientView, match } from "../db/schema.ts";

type Http = FastifyInstance<RawServerDefault, any, any, FastifyBaseLogger, ZodTypeProvider>;

const scoreSummary = z
  .object({ innings: z.number(), runs: z.number(), wickets: z.number(), overs: z.string() })
  .nullable();

const matchSummary = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string().nullable(),
  score: scoreSummary,
});

const matchDetail = matchSummary.extend({
  servingProvider: z.enum(providers),
  occurredAt: z.iso.datetime().nullable(),
});

const notFound = z.object({ error: z.string() });

type ViewRow = typeof clientView.$inferSelect | null;

function summarise(m: typeof match.$inferSelect, v: ViewRow) {
  const hasScore = v?.runs != null;
  return {
    id: m.id,
    name: m.name,
    status: v?.status ?? null,
    score: hasScore ? { innings: v.innings!, runs: v.runs!, wickets: v.wickets!, overs: v.overs! } : null,
  };
}

export function registerReadRoutes(http: Http, db: NodePgDatabase, primaryProvider: Provider) {
  const readMatches = () =>
    db.select().from(match).leftJoin(clientView, eq(clientView.matchId, match.id)).orderBy(match.id);

  http.get("/matches", { schema: { response: { 200: z.array(matchSummary) } } }, async () => {
    const rows = await readMatches();
    return rows.map((r) => summarise(r.match, r.client_view));
  });

  http.get(
    "/matches/:id",
    {
      schema: {
        params: z.object({ id: z.string() }),
        response: { 200: matchDetail, 404: notFound },
      },
    },
    async (req, reply) => {
      const [row] = await readMatches().where(eq(match.id, req.params.id));
      if (!row) return reply.code(404).send({ error: "match not found" });
      const v = row.client_view;
      return {
        ...summarise(row.match, v),
        servingProvider: (v?.servingProvider as Provider | undefined) ?? primaryProvider,
        occurredAt: v?.snapshotOccurredAt?.toISOString() ?? null,
      };
    },
  );
}
