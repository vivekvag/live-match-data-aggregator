import { startFakeProviderB } from "./fake-provider-b.ts";

// AUTO_ADVANCE_MS unset or 0 = step frames by hand with POST /control/advance.
const fake = await startFakeProviderB({
  port: Number(process.env.PROVIDER_B_PORT ?? 4002),
  host: "0.0.0.0",
  autoAdvanceMs: Number(process.env.AUTO_ADVANCE_MS ?? 0),
});
console.log(`fake Provider B listening on ${fake.url}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await fake.stop();
    process.exit(0);
  });
}
