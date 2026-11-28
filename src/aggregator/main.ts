import { createAggregator } from "./create-aggregator.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const pollIntervalMs = Number(process.env.POLL_INTERVAL_MS ?? 2000);
const aggregator = createAggregator({
  databaseUrl,
  providerBUrl: process.env.PROVIDER_B_URL ?? "http://localhost:4002",
  pollIntervalMs,
});

await aggregator.http.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
console.log(`aggregator listening on ${process.env.PORT ?? 3000}`);

// Each tick schedules the next after it finishes, so ticks never overlap and backoff applies.
let timer: NodeJS.Timeout;
const tick = async () => {
  await aggregator.pollOnce().catch(console.error);
  timer = setTimeout(tick, aggregator.nextPollDelayMs());
};
timer = setTimeout(tick, 0);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    clearTimeout(timer);
    await aggregator.close();
    process.exit(0);
  });
}
