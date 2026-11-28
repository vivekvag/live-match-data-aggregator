import { afterAll, describe, expect, it } from "vitest";
import { loadScenario, scenarioNames } from "../src/mock-provider-a/scenarios.ts";
import { createTestAggregator } from "./aggregator.ts";

const aggregator = createTestAggregator();
afterAll(() => aggregator.close());

const get = async (url: string) => (await aggregator.http.inject({ method: "GET", url })).json();

// ASSIGNMENT.md "Worked push example": score and commentary after each of the six steps.
// The README names b3/b4 without text; the scenario uses "single" and "four".
const expected = [
  { score: "4/0", balls: [["b1", "four"]] },
  {
    score: "4/1",
    balls: [
      ["b1", "four"],
      ["b2", "out"],
    ],
  },
  {
    score: "4/1",
    balls: [
      ["b1", "four"],
      ["b2", "out"],
    ],
  },
  {
    score: "10/1",
    balls: [
      ["b1", "four"],
      ["b2", "out"],
      ["b4", "four"],
    ],
  },
  {
    score: "10/1",
    balls: [
      ["b1", "four"],
      ["b2", "out"],
      ["b3", "single"],
      ["b4", "four"],
    ],
  },
  {
    score: "10/1",
    balls: [
      ["b1", "four"],
      ["b2", "out, review stays out"],
      ["b3", "single"],
      ["b4", "four"],
    ],
  },
];

describe("fake Provider A scenarios", () => {
  it("lists every graded scenario", () => {
    expect(scenarioNames().sort()).toEqual(
      [
        "correction",
        "delayed-old-snapshot",
        "duplicate",
        "full-demo",
        "ordered",
        "out-of-order",
        "worked-example",
      ].sort(),
    );
  });

  it("replays the worked example step by step with the README's score and commentary", async () => {
    const steps = loadScenario("worked-example");
    expect(steps).toHaveLength(6);
    for (const [i, step] of steps.entries()) {
      const res = await aggregator.http.inject({ method: "POST", url: "/webhooks/provider-a", payload: step.body });
      expect(res.statusCode).toBe(200);
      const score = await get("/matches/match-1001/score");
      const commentary = await get("/matches/match-1001/commentary");
      expect(`${score.runs}/${score.wickets}`, `step ${i + 1}`).toBe(expected[i].score);
      expect(
        commentary.map((b: { ballId: string; text: string }) => [b.ballId, b.text]),
        `step ${i + 1}`,
      ).toEqual(expected[i].balls);
    }
  });

  it("loads the same deliveries on every replay", () => {
    for (const name of scenarioNames()) expect(loadScenario(name)).toEqual(loadScenario(name));
  });
});
