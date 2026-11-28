import { z } from "zod";

export const providers = ["provider-a", "provider-b"] as const;
export type Provider = (typeof providers)[number];

const nonNegativeInt = z.number().int().nonnegative();
const positiveInt = z.number().int().positive();

/** Snapshot fields as both providers send them. */
export const snapshotFields = z.object({
  sequence: positiveInt,
  revision: positiveInt,
  status: z.enum(["scheduled", "live", "innings_break", "completed", "abandoned"]),
  innings: positiveInt,
  runs: nonNegativeInt,
  wickets: nonNegativeInt,
  overs: z.string(),
});
export type SnapshotStatus = z.infer<typeof snapshotFields>["status"];

/** Ball fields as both providers send them. Text is capped so one ball cannot bloat the client view. */
export const ballFields = z.object({
  ballId: z.string().min(1),
  sequence: positiveInt,
  revision: positiveInt,
  innings: positiveInt,
  over: nonNegativeInt,
  ball: nonNegativeInt,
  text: z.string().max(2000),
});
