import { and, eq, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { z } from "zod";
import type { ballFields, Provider, snapshotFields } from "../core/provider.ts";
import {
  ball,
  clientView,
  inboundRecord,
  processedDelivery,
  providerMatch,
  snapshot,
  type InboundKind,
  type InboundOutcome,
  type PartOutcome,
} from "../db/schema.ts";

export type SnapshotInput = z.infer<typeof snapshotFields> & { occurredAt: string | null };
export type BallInput = z.infer<typeof ballFields> & { occurredAt: string | null };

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

export type IngestOutcome =
  | { kind: "unknown-match" }
  | { kind: "duplicate" }
  | { kind: "processed"; snapshot: PartOutcome; ball: PartOutcome };

/**
 * A body that always stores: NUL and lone surrogates become U+FFFD and a JSON null is wrapped,
 * since inbound_record.body is NOT NULL. For rejected and error bodies only; valid ones are stored unchanged.
 */
export function cleanBody(value: unknown): unknown {
  if (value === null) return { body: null };
  return clean(value);
}

function clean(value: unknown): unknown {
  if (typeof value === "string") return value.toWellFormed().replaceAll("\0", "\uFFFD");
  if (Array.isArray(value)) return value.map(clean);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [clean(key), clean(item)]));
  }
  return value;
}

/** Stores a body that failed validation, with outcome "rejected". */
export async function recordRejected(
  db: NodePgDatabase,
  rejected: { provider: Provider; kind: InboundKind; deliveryId?: string; body: unknown },
) {
  await db.insert(inboundRecord).values({
    ...rejected,
    deliveryId: rejected.deliveryId === undefined ? null : (clean(rejected.deliveryId) as string),
    body: cleanBody(rejected.body),
    outcome: "rejected",
  });
}

/** The one ingestion entry for push and poll: one transaction, under the per-match advisory lock (ADR 0004). */
export function ingest(db: NodePgDatabase, primaryProvider: Provider, update: Update): Promise<IngestOutcome> {
  return db.transaction(async (tx) => {
    const [mapped] = await tx
      .select({ matchId: providerMatch.matchId })
      .from(providerMatch)
      .where(
        and(eq(providerMatch.provider, update.provider), eq(providerMatch.providerMatchId, update.providerMatchId)),
      );
    const record = (outcome: InboundOutcome | null) =>
      tx
        .insert(inboundRecord)
        .values({
          provider: update.provider,
          kind: update.kind,
          deliveryId: update.deliveryId ?? null,
          body: update.body,
          outcome,
        })
        .returning({ id: inboundRecord.id });

    if (!mapped) {
      await record("unknown-match");
      return { kind: "unknown-match" };
    }
    const { matchId } = mapped;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${matchId}))`);
    const [{ id }] = await record(null);
    const setOutcome = (outcome: InboundOutcome) =>
      tx.update(inboundRecord).set({ outcome }).where(eq(inboundRecord.id, id));

    if (update.deliveryId !== undefined) {
      const inserted = await tx
        .insert(processedDelivery)
        .values({ provider: update.provider, deliveryId: update.deliveryId })
        .onConflictDoNothing()
        .returning();
      if (!inserted.length) {
        await setOutcome("duplicate");
        return { kind: "duplicate" };
      }
    }

    let snapshotOutcome: PartOutcome = "absent";
    if (update.snapshot) {
      const { occurredAt, ...fields } = update.snapshot;
      const row = {
        matchId,
        provider: update.provider,
        ...fields,
        occurredAt: occurredAt ? new Date(occurredAt) : null,
      };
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
    for (const incoming of update.balls ?? []) {
      const row = {
        matchId,
        provider: update.provider,
        ...incoming,
        occurredAt: incoming.occurredAt ? new Date(incoming.occurredAt) : null,
      };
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

    if (update.provider === primaryProvider && (outcome.snapshot === "applied" || outcome.ball === "applied")) {
      await rebuildClientView(tx, matchId, primaryProvider);
    }
    return { kind: "processed", ...outcome };
  });
}

/** Rebuilds every client view built from another provider, e.g. after PRIMARY_PROVIDER changed and a restart. */
export async function rebuildViewsFromOtherProvider(db: NodePgDatabase, primaryProvider: Provider) {
  const outdated = await db
    .select({ matchId: clientView.matchId })
    .from(clientView)
    .where(ne(clientView.primaryProvider, primaryProvider));
  for (const { matchId } of outdated) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${matchId}))`);
      await rebuildClientView(tx, matchId, primaryProvider);
    });
  }
}

type Tx = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];

/** Rebuilds the served view from the primary provider's stored state and bumps the view version. */
async function rebuildClientView(tx: Tx, matchId: string, primaryProvider: Provider) {
  const [stored] = await tx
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
    primaryProvider,
    status: stored?.status ?? null,
    innings: stored?.innings ?? null,
    runs: stored?.runs ?? null,
    wickets: stored?.wickets ?? null,
    overs: stored?.overs ?? null,
    snapshotOccurredAt: stored?.occurredAt ?? null,
    commentary: balls.map(({ matchId: _matchId, provider: _provider, ...served }) => ({
      ...served,
      occurredAt: served.occurredAt?.toISOString() ?? null,
    })),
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
