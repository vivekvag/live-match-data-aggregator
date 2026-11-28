import { bigserial, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { Provider, SnapshotStatus } from "../core/provider.ts";

export type InboundKind = "delivery" | "poll-score" | "poll-commentary";
export type PartOutcome = "applied" | "stale" | "absent";
/** Null only inside the ingest transaction, before the outcome is known. */
export type InboundOutcome =
  | "unknown-match"
  | "duplicate"
  | "rejected"
  | "error"
  | { snapshot: PartOutcome; ball: PartOutcome };

/** One ball as served in the client view's commentary list. */
export type BallView = {
  ballId: string;
  sequence: number;
  revision: number;
  innings: number;
  over: number;
  ball: number;
  text: string;
  occurredAt: string | null;
};

export const match = pgTable("match", {
  id: text().primaryKey(),
  name: text().notNull(),
});

export const providerMatch = pgTable(
  "provider_match",
  {
    provider: text().$type<Provider>().notNull(),
    providerMatchId: text().notNull(),
    matchId: text()
      .notNull()
      .references(() => match.id),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerMatchId] })],
);

export const inboundRecord = pgTable("inbound_record", {
  id: bigserial({ mode: "number" }).primaryKey(),
  provider: text().$type<Provider>().notNull(),
  kind: text().$type<InboundKind>().notNull(),
  deliveryId: text(),
  body: jsonb().notNull(),
  outcome: jsonb().$type<InboundOutcome>(),
  receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const processedDelivery = pgTable(
  "processed_delivery",
  {
    provider: text().$type<Provider>().notNull(),
    deliveryId: text().notNull(),
    processedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.deliveryId] })],
);

export const snapshot = pgTable(
  "snapshot",
  {
    matchId: text()
      .notNull()
      .references(() => match.id),
    provider: text().$type<Provider>().notNull(),
    sequence: integer().notNull(),
    revision: integer().notNull(),
    status: text().$type<SnapshotStatus>().notNull(),
    innings: integer().notNull(),
    runs: integer().notNull(),
    wickets: integer().notNull(),
    overs: text().notNull(),
    occurredAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.matchId, t.provider] })],
);

export const ball = pgTable(
  "ball",
  {
    matchId: text()
      .notNull()
      .references(() => match.id),
    provider: text().$type<Provider>().notNull(),
    ballId: text().notNull(),
    sequence: integer().notNull(),
    revision: integer().notNull(),
    innings: integer().notNull(),
    over: integer().notNull(),
    ball: integer().notNull(),
    text: text().notNull(),
    occurredAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.matchId, t.provider, t.ballId] })],
);

export const clientView = pgTable("client_view", {
  matchId: text()
    .primaryKey()
    .references(() => match.id),
  primaryProvider: text().$type<Provider>().notNull(),
  status: text().$type<SnapshotStatus>(),
  innings: integer(),
  runs: integer(),
  wickets: integer(),
  overs: text(),
  snapshotOccurredAt: timestamp({ withTimezone: true }),
  commentary: jsonb().$type<BallView[]>().notNull().default([]),
  viewVersion: integer().notNull().default(0),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
