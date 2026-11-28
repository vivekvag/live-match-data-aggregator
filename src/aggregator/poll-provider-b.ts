import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import type { Provider } from "../core/provider.ts";
import { inboundRecord, providerMatch } from "../db/schema.ts";
import { ingest, recordRejected, type InboundKind } from "./ingest.ts";

const count = z.number().int().nonnegative();
const counter = z.number().int().positive();

const scoreResponse = z.object({
  provider: z.literal("provider-b"),
  providerMatchId: z.string().min(1),
  snapshot: z.object({
    sequence: counter,
    revision: counter,
    status: z.enum(["scheduled", "live", "innings_break", "completed", "abandoned"]),
    innings: counter,
    runs: count,
    wickets: count,
    overs: z.string(),
    asOf: z.iso.datetime(),
  }),
});

const commentaryResponse = z.object({
  provider: z.literal("provider-b"),
  providerMatchId: z.string().min(1),
  items: z.array(
    z.object({
      ballId: z.string().min(1),
      sequence: counter,
      revision: counter,
      innings: counter,
      over: count,
      ball: count,
      text: z.string().max(2000),
      occurredAt: z.iso.datetime(),
    }),
  ),
});

const requestTimeoutMs = 1500;

/** Wait before the next tick: the interval after a success, else 2, 4, 8 s ... capped at 30 s. */
export function nextPollDelayMs(consecutiveFailures: number, intervalMs: number) {
  return consecutiveFailures === 0 ? intervalMs : Math.min(2000 * 2 ** (consecutiveFailures - 1), 30_000);
}

/** Polls every Provider B match; any failed fetch, bad body or storage error counts the tick as failed. */
export function createProviderBPoller(db: NodePgDatabase, primaryProvider: Provider, baseUrl: string) {
  let failures = 0;

  // Fetches one endpoint and parses it, keeping the raw body. On failure stores what came back and returns null.
  async function fetchPart<T>(
    url: string,
    kind: InboundKind,
    schema: z.ZodType<T>,
  ): Promise<{ data: T; body: unknown } | null> {
    let body: unknown;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(requestTimeoutMs) });
      const text = await res.text();
      if (!res.ok) return await recordError(kind, { status: res.status, text });
      try {
        body = JSON.parse(text);
      } catch {
        return await recordError(kind, { status: res.status, error: "non-json", text });
      }
    } catch (err) {
      const timedOut = err instanceof Error && err.name === "TimeoutError";
      return await recordError(kind, { error: timedOut ? "timeout" : "network" });
    }
    const parsed = schema.safeParse(body);
    if (parsed.success) return { data: parsed.data, body };
    await recordRejected(db, { provider: "provider-b", kind, body });
    return null;
  }

  async function recordError(kind: InboundKind, body: object) {
    await db.insert(inboundRecord).values({ provider: "provider-b", kind, body, outcome: "error" });
    return null;
  }
  async function pollMatch(providerMatchId: string) {
    const base = `${baseUrl.replace(/\/$/, "")}/provider/matches/${encodeURIComponent(providerMatchId)}`;
    const [score, commentary] = await Promise.all([
      fetchPart(`${base}/score`, "poll-score", scoreResponse),
      fetchPart(`${base}/commentary`, "poll-commentary", commentaryResponse),
    ]);
    // Each part is applied on its own: a failed score does not hold back good commentary.
    if (score) {
      const { asOf, ...s } = score.data.snapshot;
      await ingest(db, primaryProvider, {
        provider: "provider-b",
        kind: "poll-score",
        providerMatchId,
        body: score.body,
        snapshot: { ...s, occurredAt: asOf },
      });
    }
    if (commentary) {
      await ingest(db, primaryProvider, {
        provider: "provider-b",
        kind: "poll-commentary",
        providerMatchId,
        body: commentary.body,
        balls: commentary.data.items,
      });
    }
    return Boolean(score && commentary);
  }

  /** One tick over every Provider B match. Never throws; resolves to the number of consecutive failed ticks. */
  return async function pollOnce() {
    let ok = true;
    try {
      const matches = await db
        .select({ id: providerMatch.providerMatchId })
        .from(providerMatch)
        .where(eq(providerMatch.provider, "provider-b"));
      for (const { id } of matches) ok = (await pollMatch(id)) && ok;
    } catch (err) {
      console.error("poll tick failed", err); // e.g. the database is down
      ok = false;
    }
    failures = ok ? 0 : failures + 1;
    return failures;
  };
}
