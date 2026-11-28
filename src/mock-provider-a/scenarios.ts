import { readdirSync, readFileSync } from "node:fs";

// One JSON file per scenario: an ordered list of deliveries, each with an optional wait before it is sent.
export type Step = { delayMs?: number; body: { deliveryId: string } & Record<string, unknown> };

const dir = new URL("./scenarios/", import.meta.url);

export function scenarioNames(): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5));
}

export function loadScenario(name: string): Step[] {
  if (!scenarioNames().includes(name))
    throw new Error(`unknown scenario "${name}", try: ${scenarioNames().join(", ")}`);
  return JSON.parse(readFileSync(new URL(`${name}.json`, dir), "utf8"));
}
