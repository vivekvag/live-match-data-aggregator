import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { ballFields, snapshotFields, storableBody, type Provider } from "../core/provider.ts";
import { inboundRecord, providerMatch, type InboundKind } from "../db/schema.ts";
import { cleanBody, ingest, recordRejected, type Update } from "./ingest.ts";

const scoreResponse = z.object({
  provider: z.literal("provider-b"),
  providerMatchId: z.string().min(1),
  snapshot: snapshotFields.extend({ asOf: z.iso.datetime() }),
});

const commentaryResponse = z.object({
  provider: z.literal("provider-b"),
  providerMatchId: z.string().min(1),
  items: z.array(ballFields.extend({ occurredAt: z.iso.datetime() })),
});

const requestTimeoutMs = 1500;
const maxResponseBytes = 1024 * 1024;

/** The body as text, or null once it passes the size cap (by content-length or while reading). */
async function readCapped(res: Response): Promise<string | null> {
  if (Number(res.headers.get("content-length")) > maxResponseBytes) {
    await res.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength;
    if (size > maxResponseBytes) return null; // leaving the loop cancels the stream
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Wait before the next tick: the interval after a success, else 2, 4, 8 s ... capped at 30 s. */
export function nextPollDelayMs(consecutiveFailures: number, intervalMs: number) {
  return consecutiveFailures === 0 ? intervalMs : Math.min(2000 * 2 ** (consecutiveFailures - 1), 30_000);
}

/** Polls every Provider B match; any failed fetch, bad body or storage error counts the tick as failed. */
export function createProviderBPoller(db: NodePgDatabase, primaryProvider: Provider, baseUrl: string) {
  let failures = 0;

  // Fetches one endpoint and parses it, keeping the raw body. On failure stores what came back and returns null.
  async function fetchPart<T extends { providerMatchId: string }>(
    url: string,
    kind: InboundKind,
    schema: z.ZodType<T>,
    providerMatchId: string,
  ): Promise<{ data: T; body: unknown } | null> {
    let body: unknown;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(requestTimeoutMs) });
      const text = await readCapped(res);
      if (text === null) return await recordError(kind, { status: res.status, error: "too-large" });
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
    const parsed = storableBody.pipe(schema).safeParse(body);
    // A body for another match than the one asked for is not applied.
    if (parsed.success && parsed.data.providerMatchId === providerMatchId) return { data: parsed.data, body };
    await recordRejected(db, { provider: "provider-b", kind, body });
    return null;
  }

  async function recordError(kind: InboundKind, body: object) {
    await db.insert(inboundRecord).values({ provider: "provider-b", kind, body: cleanBody(body), outcome: "error" });
    return null;
  }

  // A storage error on one part fails the tick but does not stop the other part or the other matches.
  async function ingestPart(update: Update) {
    try {
      await ingest(db, primaryProvider, update);
      return true;
    } catch (err) {
      console.error(`poll ${update.kind} for ${update.providerMatchId} failed`, err);
      return false;
    }
  }

  async function pollMatch(providerMatchId: string) {
    const base = `${baseUrl.replace(/\/$/, "")}/provider/matches/${encodeURIComponent(providerMatchId)}`;
    const [score, commentary] = await Promise.all([
      fetchPart(`${base}/score`, "poll-score", scoreResponse, providerMatchId),
      fetchPart(`${base}/commentary`, "poll-commentary", commentaryResponse, providerMatchId),
    ]);
    // Each part is applied on its own: a failed score does not hold back good commentary.
    let scoreOk = false;
    if (score) {
      const { asOf, ...fields } = score.data.snapshot;
      scoreOk = await ingestPart({
        provider: "provider-b",
        kind: "poll-score",
        providerMatchId,
        body: score.body,
        snapshot: { ...fields, occurredAt: asOf },
      });
    }
    const commentaryOk =
      commentary !== null &&
      (await ingestPart({
        provider: "provider-b",
        kind: "poll-commentary",
        providerMatchId,
        body: commentary.body,
        balls: commentary.data.items,
      }));
    return scoreOk && commentaryOk;
  }

  /** One tick over every Provider B match. Never throws; resolves to the number of consecutive failed ticks. */
  return async function pollOnce() {
    let ok = true;
    try {
      const matches = await db
        .select({ id: providerMatch.providerMatchId })
        .from(providerMatch)
        .where(eq(providerMatch.provider, "provider-b"));
      for (const { id } of matches) {
        // A failed match, e.g. storing an error record failed, does not skip the matches after it.
        try {
          ok = (await pollMatch(id)) && ok;
        } catch (err) {
          console.error(`poll ${id} failed`, err);
          ok = false;
        }
      }
    } catch (err) {
      console.error("poll tick failed", err); // e.g. the database is down
      ok = false;
    }
    failures = ok ? 0 : failures + 1;
    return failures;
  };
}
