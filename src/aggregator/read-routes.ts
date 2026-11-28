import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { providers, type Provider } from "../core/provider.ts";
import { clientView, match } from "../db/schema.ts";
import type { Http } from "./create-aggregator.ts";

const scoreFields = z.object({
  innings: z.number().nullable(),
  runs: z.number().nullable(),
  wickets: z.number().nullable(),
  overs: z.string().nullable(),
});

const servedFrom = {
  primaryProvider: z.enum(providers),
  occurredAt: z.iso.datetime().nullable(),
};

const matchSummary = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string().nullable(),
  score: scoreFields.nullable(),
});

const matchDetail = matchSummary.extend(servedFrom);

const matchScore = scoreFields.extend({ status: z.string().nullable(), ...servedFrom });

const servedBall = z.object({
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
const byId = z.object({ id: z.string() });

type ViewRow = typeof clientView.$inferSelect | null;

/** The one score shape, used by the summary and the score route. */
function scoreOf(view: ViewRow) {
  return {
    innings: view?.innings ?? null,
    runs: view?.runs ?? null,
    wickets: view?.wickets ?? null,
    overs: view?.overs ?? null,
  };
}

function summarise(matchRow: typeof match.$inferSelect, view: ViewRow) {
  return {
    id: matchRow.id,
    name: matchRow.name,
    status: view?.status ?? null,
    score: view?.runs != null ? scoreOf(view) : null,
  };
}

/** Sets the ETag from the view version(s); true when the client copy is current and a 304 was sent. */
function notModified(req: FastifyRequest, reply: FastifyReply, versions: (number | undefined)[]) {
  const etag = `"v${versions.map((version) => version ?? 0).join("-")}"`;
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

  /** The match and its view, or undefined once a 404 or 304 has been sent. */
  async function findMatch(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) {
    const [row] = await readMatches().where(eq(match.id, req.params.id));
    if (!row) {
      reply.code(404).send({ error: "match not found" });
      return undefined;
    }
    if (notModified(req, reply, [row.client_view?.viewVersion])) return undefined;
    return row;
  }

  const servedFromOf = (view: ViewRow) => ({
    primaryProvider: view?.primaryProvider ?? primaryProvider,
    occurredAt: view?.snapshotOccurredAt?.toISOString() ?? null,
  });

  http.get("/matches", { schema: { response: { 200: z.array(matchSummary) } } }, async (req, reply) => {
    const rows = await readMatches();
    if (
      notModified(
        req,
        reply,
        rows.map((row) => row.client_view?.viewVersion),
      )
    )
      return reply;
    return rows.map((row) => summarise(row.match, row.client_view));
  });

  http.get(
    "/matches/:id",
    { schema: { params: byId, response: { 200: matchDetail, 404: notFound } } },
    async (req, reply) => {
      const row = await findMatch(req, reply);
      if (!row) return reply;
      return { ...summarise(row.match, row.client_view), ...servedFromOf(row.client_view) };
    },
  );

  http.get(
    "/matches/:id/score",
    { schema: { params: byId, response: { 200: matchScore, 404: notFound } } },
    async (req, reply) => {
      const row = await findMatch(req, reply);
      if (!row) return reply;
      const view = row.client_view;
      return { status: view?.status ?? null, ...scoreOf(view), ...servedFromOf(view) };
    },
  );

  http.get(
    "/matches/:id/commentary",
    { schema: { params: byId, response: { 200: z.array(servedBall), 404: notFound } } },
    async (req, reply) => {
      const row = await findMatch(req, reply);
      if (!row) return reply;
      return row.client_view?.commentary ?? [];
    },
  );
}
