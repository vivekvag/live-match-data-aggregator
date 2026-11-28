import { setTimeout } from "node:timers/promises";
import { loadScenario, scenarioNames } from "./scenarios.ts";

// Usage: npm run mock:a -- <scenario>   (WEBHOOK_URL overrides the target)
const name = process.argv[2];
if (!name) {
  console.error(`usage: npm run mock:a -- <scenario>\nscenarios: ${scenarioNames().join(", ")}`);
  process.exit(1);
}
const url = process.env.WEBHOOK_URL ?? `http://localhost:${process.env.PORT ?? 3000}/webhooks/provider-a`;

for (const step of loadScenario(name)) {
  if (step.delayMs) await setTimeout(step.delayMs);
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(step.body),
  });
  console.log(`${step.body.deliveryId} -> ${res.status} ${await res.text()}`);
}
