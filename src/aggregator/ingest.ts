import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Provider } from "../core/provider.ts";
import { ball, clientView, inboundRecord, processedDelivery, providerMatch, snapshot } from "../db/schema.ts";

export type PartOutcome = "applied" | "stale" | "absent";
export type InboundKind = "delivery" | "poll-score" | "poll-commentary";

export type SnapshotInput = {
  sequence: number;
  revision: number;
  status: string;
  innings: number;
  runs: number;
  wickets: number;
  overs: string;
  occurredAt: string | null;
};

export type BallInput = {
  ballId: string;
  sequence: number;
  revision: number;
  innings: number;
  over: number;
  ball: number;
  text: string;
  occurredAt: string | null;
};

export type Update = {
  provider: Provider;
  kind: InboundKind;
  providerMatchId: string;
  /** Set for push deliveries; a repeat is a duplicate. */
  deliveryId?: string;
  /** Raw body, stored unchanged on the inbound record. */
  body: unknown;
  snapshot?: SnapshotInput;
  /** A sends one ball, B a list. Outcome: applied if any ball applied, stale if all stale, absent if none. */
  balls?: BallInput[];
};

export type IngestResult =
  | { kind: "unknown-match" }
  | { kind: "duplicate" }
  | { kind: "processed"; snapshot: PartOutcome; ball: PartOutcome };

/** Stores a body that failed validation, with outcome "rejected". */
export async function recordRejected(
  db: NodePgDatabase,
  r: { provider: Provider; kind: InboundKind; deliveryId?: string; body: unknown },
) {
  await db.insert(inboundRecord).values({ ...r, deliveryId: r.deliveryId ?? null, outcome: "rejected" });
}

/** The one ingestion entry for push and poll: one transaction, under the per-match advisory lock (ADR 0004). */
export function ingest(db: NodePgDatabase, primaryProvider: Provider, u: Update): Promise<IngestResult> {
  return db.transaction(async (tx) => {
    const [mapped] = await tx
      .select({ matchId: providerMatch.matchId })
      .from(providerMatch)
      .where(and(eq(providerMatch.provider, u.provider), eq(providerMatch.providerMatchId, u.providerMatchId)));
    const record = (outcome: unknown) =>
      tx
        .insert(inboundRecord)
        .values({ provider: u.provider, kind: u.kind, deliveryId: u.deliveryId ?? null, body: u.body, outcome })
        .returning({ id: inboundRecord.id });

    if (!mapped) {
      await record("unknown-match");
      return { kind: "unknown-match" };
    }
    const { matchId } = mapped;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${matchId}))`);
    const [{ id }] = await record(null);
    const setOutcome = (outcome: unknown) =>
      tx.update(inboundRecord).set({ outcome }).where(eq(inboundRecord.id, id));

    if (u.deliveryId !== undefined) {
      const inserted = await tx
        .insert(processedDelivery)
        .values({ provider: u.provider, deliveryId: u.deliveryId })
        .onConflictDoNothing()
        .returning();
      if (!inserted.length) {
        await setOutcome("duplicate");
        return { kind: "duplicate" };
      }
    }

    let snapshotOutcome: PartOutcome = "absent";
    if (u.snapshot) {
      const { occurredAt, ...s } = u.snapshot;
      const row = { matchId, provider: u.provider, ...s, occurredAt: occurredAt ? new Date(occurredAt) : null };
      const applied = await tx
        .insert(snapshot)
        .values(row)
        .onConflictDoUpdate({
          target: [snapshot.matchId, snapshot.provider],
          set: { ...row, updatedAt: sql`now()` },
          // Strictly newer: (sequence, revision) compared as a pair, sequence first.
          setWhere: sql`(${snapshot.sequence}, ${snapshot.revision}) < (excluded.sequence, excluded.revision)`,
        })
        .returning({ matchId: snapshot.matchId });
      snapshotOutcome = applied.length ? "applied" : "stale";
    }

    let ballOutcome: PartOutcome = "absent";
    for (const b of u.balls ?? []) {
      const row = { matchId, provider: u.provider, ...b, occurredAt: b.occurredAt ? new Date(b.occurredAt) : null };
      const applied = await tx
        .insert(ball)
        .values(row)
        .onConflictDoUpdate({
          target: [ball.matchId, ball.provider, ball.ballId],
          set: row,
          // New ball id, or a strictly higher revision of a known one.
          setWhere: sql`${ball.revision} < excluded.revision`,
        })
        .returning({ ballId: ball.ballId });
      if (applied.length) ballOutcome = "applied";
      else if (ballOutcome === "absent") ballOutcome = "stale";
    }

    const outcome = { snapshot: snapshotOutcome, ball: ballOutcome };
    await setOutcome(outcome);

    if (u.provider === primaryProvider && (outcome.snapshot === "applied" || outcome.ball === "applied")) {
      await rebuildClientView(tx, matchId, primaryProvider);
    }
    return { kind: "processed", ...outcome };
  });
}

type Tx = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];

/** Rebuilds the served view from the primary provider's stored state and bumps the view version. */
async function rebuildClientView(tx: Tx, matchId: string, primaryProvider: Provider) {
  const [s] = await tx
    .select()
    .from(snapshot)
    .where(and(eq(snapshot.matchId, matchId), eq(snapshot.provider, primaryProvider)));
  // ponytail: rebuilds the full list per ball; append only the newest ball if a match nears ~600 balls
  const balls = await tx
    .select()
    .from(ball)
    .where(and(eq(ball.matchId, matchId), eq(ball.provider, primaryProvider)))
    .orderBy(ball.sequence);
  const view = {
    matchId,
    servingProvider: primaryProvider,
    status: s?.status ?? null,
    innings: s?.innings ?? null,
    runs: s?.runs ?? null,
    wickets: s?.wickets ?? null,
    overs: s?.overs ?? null,
    snapshotOccurredAt: s?.occurredAt ?? null,
    commentary: balls.map(({ matchId: _m, provider: _p, ...b }) => ({ ...b, occurredAt: b.occurredAt?.toISOString() ?? null })),
    updatedAt: new Date(),
  };
  await tx
    .insert(clientView)
    .values({ ...view, viewVersion: 1 })
    .onConflictDoUpdate({
      target: clientView.matchId,
      set: { ...view, viewVersion: sql`${clientView.viewVersion} + 1` },
    });
}
