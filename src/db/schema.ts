import { bigserial, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export const match = pgTable("match", {
  id: text().primaryKey(),
  name: text().notNull(),
});

export const providerMatch = pgTable(
  "provider_match",
  {
    provider: text().notNull(),
    providerMatchId: text().notNull(),
    matchId: text()
      .notNull()
      .references(() => match.id),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerMatchId] })],
);

export const inboundRecord = pgTable("inbound_record", {
  id: bigserial({ mode: "number" }).primaryKey(),
  provider: text().notNull(),
  kind: text().notNull(),
  deliveryId: text(),
  body: jsonb().notNull(),
  outcome: jsonb(),
  receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const processedDelivery = pgTable(
  "processed_delivery",
  {
    provider: text().notNull(),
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
    provider: text().notNull(),
    sequence: integer().notNull(),
    revision: integer().notNull(),
    status: text().notNull(),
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
    provider: text().notNull(),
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
  servingProvider: text().notNull(),
  status: text(),
  innings: integer(),
  runs: integer(),
  wickets: integer(),
  overs: text(),
  snapshotOccurredAt: timestamp({ withTimezone: true }),
  commentary: jsonb().notNull().default([]),
  viewVersion: integer().notNull().default(0),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
