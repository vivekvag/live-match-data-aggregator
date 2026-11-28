import { z } from "zod";

export const providers = ["provider-a", "provider-b"] as const;
export type Provider = (typeof providers)[number];

// Stored in Postgres integer (int4) columns.
const maxInt = 2_147_483_647;
const nonNegativeInt = z.number().int().nonnegative().max(maxInt);
const positiveInt = z.number().int().positive().max(maxInt);

/** Postgres text and jsonb cannot hold NUL or lone surrogates; true if no string or key in the value has one. */
export function isStorable(value: unknown): boolean {
  if (typeof value === "string") return value.isWellFormed() && !value.includes("\0");
  if (value !== null && typeof value === "object") {
    return Object.entries(value).every(([key, item]) => isStorable(key) && isStorable(item));
  }
  return true;
}

/** Checks the whole raw body, unknown keys included, since the raw body is stored as is. */
export const storableBody = z.unknown().refine(isStorable, "text contains NUL or a lone surrogate");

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
