import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { FastifyReply, FastifyRequest, FastifyInstance, FastifyBaseLogger, RawServerDefault } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { providers, type Provider } from "../core/provider.ts";
import { clientView, match } from "../db/schema.ts";

export type Http = FastifyInstance<RawServerDefault, any, any, FastifyBaseLogger, ZodTypeProvider>;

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

const matchScore = z.object({
  status: z.string().nullable(),
  innings: z.number().nullable(),
  runs: z.number().nullable(),
  wickets: z.number().nullable(),
  overs: z.string().nullable(),
  servingProvider: z.enum(providers),
  occurredAt: z.iso.datetime().nullable(),
});

const commentaryEntry = z.object({
  ballId: z.string(),
  sequence: z.number(),
  revision: z.number(),
  innings: z.number(),
  over: z.number(),
  ball: z.number(),
  text: z.string(),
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

/** Sets the ETag from the view version(s); true when the client copy is current and a 304 was sent. */
function notModified(req: FastifyRequest, reply: FastifyReply, versions: (number | undefined)[]) {
  const etag = `"v${versions.map((v) => v ?? 0).join("-")}"`;
  reply.header("etag", etag);
  // If-None-Match may list several tags, mark them weak (W/), or be "*" for any version.
  const tags = (req.headers["if-none-match"] ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, ""));
  if (!tags.includes(etag) && !tags.includes("*")) return false;
  reply.code(304).send();
  return true;
}

export function registerReadRoutes(http: Http, db: NodePgDatabase, primaryProvider: Provider) {
  const readMatches = () =>
    db.select().from(match).leftJoin(clientView, eq(clientView.matchId, match.id)).orderBy(match.id);

  http.get("/matches", { schema: { response: { 200: z.array(matchSummary) } } }, async (req, reply) => {
    const rows = await readMatches();
    if (notModified(req, reply, rows.map((r) => r.client_view?.viewVersion))) return reply;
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
      if (notModified(req, reply, [v?.viewVersion])) return reply;
      return {
        ...summarise(row.match, v),
        servingProvider: (v?.servingProvider as Provider | undefined) ?? primaryProvider,
        occurredAt: v?.snapshotOccurredAt?.toISOString() ?? null,
      };
    },
  );

  http.get(
    "/matches/:id/score",
    {
      schema: {
        params: z.object({ id: z.string() }),
        response: { 200: matchScore, 404: notFound },
      },
    },
    async (req, reply) => {
      const [row] = await readMatches().where(eq(match.id, req.params.id));
      if (!row) return reply.code(404).send({ error: "match not found" });
      const v = row.client_view;
      if (notModified(req, reply, [v?.viewVersion])) return reply;
      return {
        status: v?.status ?? null,
        innings: v?.innings ?? null,
        runs: v?.runs ?? null,
        wickets: v?.wickets ?? null,
        overs: v?.overs ?? null,
        servingProvider: (v?.servingProvider as Provider | undefined) ?? primaryProvider,
        occurredAt: v?.snapshotOccurredAt?.toISOString() ?? null,
      };
    },
  );

  http.get(
    "/matches/:id/commentary",
    {
      schema: {
        params: z.object({ id: z.string() }),
        response: { 200: z.array(commentaryEntry), 404: notFound },
      },
    },
    async (req, reply) => {
      const [row] = await readMatches().where(eq(match.id, req.params.id));
      if (!row) return reply.code(404).send({ error: "match not found" });
      const v = row.client_view;
      if (notModified(req, reply, [v?.viewVersion])) return reply;
      return (v?.commentary ?? []) as z.infer<typeof commentaryEntry>[];
    },
  );
}
