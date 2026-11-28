import { z } from "zod";
import { providers } from "../core/provider.ts";
import { aggregatorDefaults, createAggregator } from "./create-aggregator.ts";
import { nextPollDelayMs } from "./poll-provider-b.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

// An empty setting counts as unset and takes the default.
const orDefault = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema);
const positiveInt = z.coerce.number().int().positive();
const settings = z
  .object({
    POLL_INTERVAL_MS: orDefault(positiveInt.default(aggregatorDefaults.pollIntervalMs)),
    PORT: orDefault(positiveInt.max(65_535).default(3000)),
    PRIMARY_PROVIDER: orDefault(z.enum(providers).default(aggregatorDefaults.primaryProvider)),
    PROVIDER_B_URL: orDefault(z.string().optional()),
  })
  .safeParse(process.env);
if (!settings.success) {
  console.error(`invalid settings:\n${z.prettifyError(settings.error)}`);
  process.exit(1);
}
const { POLL_INTERVAL_MS: pollIntervalMs, PORT: port, PRIMARY_PROVIDER, PROVIDER_B_URL } = settings.data;

const aggregator = createAggregator({ databaseUrl, providerBUrl: PROVIDER_B_URL, primaryProvider: PRIMARY_PROVIDER });

await aggregator.http.listen({ port, host: "0.0.0.0" });
console.log(`aggregator listening on ${port}`);

// Each tick schedules the next after it finishes, so ticks never overlap and backoff applies.
let timer: NodeJS.Timeout;
const tick = async () => {
  const failures = await aggregator.pollOnce();
  timer = setTimeout(tick, nextPollDelayMs(failures, pollIntervalMs));
};
timer = setTimeout(tick, 0);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    clearTimeout(timer);
    await aggregator.close();
    process.exit(0);
  });
}
