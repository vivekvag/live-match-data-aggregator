import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import type { Provider } from "../core/provider.ts";
import { providerMatch } from "../db/schema.ts";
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
      text: z.string(),
      occurredAt: z.iso.datetime(),
    }),
  ),
});

const requestTimeoutMs = 1500;

/** Polls every Provider B match; any failed fetch or bad body backs off 2, 4, 8 s, capped at 30 s. */
export function createProviderBPoller(
  db: NodePgDatabase,
  primaryProvider: Provider,
  baseUrl: string,
  intervalMs: number,
) {
  let failures = 0;

  // Fetches one endpoint and parses it, keeping the raw body. Returns null (and stores a rejected body) on any failure.
  async function fetchPart<T>(url: string, kind: InboundKind, schema: z.ZodType<T>): Promise<{ data: T; body: unknown } | null> {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(requestTimeoutMs) });
      if (!res.ok) return null;
      const body: unknown = await res.json();
      const parsed = schema.safeParse(body);
      if (!parsed.success) await recordRejected(db, { provider: "provider-b", kind, body });
      return parsed.success ? { data: parsed.data, body } : null;
    } catch {
      return null; // network error, timeout, or non-JSON body
    }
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

  return {
    async pollOnce() {
      const matches = await db
        .select({ id: providerMatch.providerMatchId })
        .from(providerMatch)
        .where(eq(providerMatch.provider, "provider-b"));
      let ok = true;
      for (const m of matches) ok = (await pollMatch(m.id)) && ok;
      failures = ok ? 0 : failures + 1;
    },
    nextDelayMs: () => (failures === 0 ? intervalMs : Math.min(2000 * 2 ** (failures - 1), 30_000)),
  };
}
