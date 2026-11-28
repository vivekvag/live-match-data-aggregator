import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startFakeProviderB } from "../src/mock-provider-b/fake-provider-b.ts";

const fake = await startFakeProviderB();
afterAll(() => fake.stop());
beforeEach(() => fetch(`${fake.url}/control/reset`, { method: "POST" }));

const score = () => fetch(`${fake.url}/provider/matches/b-match-1001/score`);
const commentary = () => fetch(`${fake.url}/provider/matches/b-match-1001/commentary`);
const advance = () => fetch(`${fake.url}/control/advance`, { method: "POST" });

describe("fake Provider B", () => {
  it("serves the first frame's score in the README shape", async () => {
    const res = await score();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      provider: "provider-b",
      providerMatchId: "b-match-1001",
      snapshot: {
        sequence: 14,
        revision: 1,
        status: "live",
        innings: 1,
        runs: 94,
        wickets: 2,
        overs: "12.3",
        asOf: "2026-10-22T14:02:40.000Z",
      },
    });
  });

  it("serves the first frame's commentary in the README shape", async () => {
    const res = await commentary();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      provider: "provider-b",
      providerMatchId: "b-match-1001",
      items: [
        {
          ballId: "inn1-12.3",
          sequence: 75,
          revision: 1,
          innings: 1,
          over: 12,
          ball: 3,
          text: "Short of a length, nudged to midwicket for a single.",
          occurredAt: "2026-10-22T14:02:40.000Z",
        },
      ],
    });
  });

  const advanceTo = async (frame: number) => {
    for (let i = 0; i < frame; i++) await advance();
  };

  it("frame 1 repeats frame 0 byte for byte (unchanged response)", async () => {
    const before = [await (await score()).text(), await (await commentary()).text()];
    await advanceTo(1);
    expect([await (await score()).text(), await (await commentary()).text()]).toEqual(before);
  });

  it("frame 2 serves a newer score, #15 98/2 (12.4)", async () => {
    await advanceTo(2);
    expect((await (await score()).json()).snapshot).toEqual({
      sequence: 15,
      revision: 1,
      status: "live",
      innings: 1,
      runs: 98,
      wickets: 2,
      overs: "12.4",
      asOf: "2026-10-22T14:03:11.000Z",
    });
  });

  it("frame 3 adds a new commentary item for ball 12.4", async () => {
    await advanceTo(3);
    const { items } = await (await commentary()).json();
    expect(items.map((i: { ballId: string }) => i.ballId)).toEqual(["inn1-12.3", "inn1-12.4"]);
    expect(items[1]).toEqual({
      ballId: "inn1-12.4",
      sequence: 76,
      revision: 1,
      innings: 1,
      over: 12,
      ball: 4,
      text: "Full and straight, driven to long-on for four.",
      occurredAt: "2026-10-22T14:03:11.000Z",
    });
  });

  it("frame 4 is stale: older tuple #14 with a fresher asOf", async () => {
    await advanceTo(4);
    expect((await (await score()).json()).snapshot).toEqual({
      sequence: 14,
      revision: 1,
      status: "live",
      innings: 1,
      runs: 94,
      wickets: 2,
      overs: "12.3",
      asOf: "2026-10-22T14:03:40.000Z",
    });
  });

  it("frame 5 is a temporary 503 on both endpoints", async () => {
    await advanceTo(5);
    expect((await score()).status).toBe(503);
    expect((await commentary()).status).toBe(503);
  });

  it("frame 6 recovers with #16 104/2 (12.6) and stays there", async () => {
    await advanceTo(8);
    expect((await (await score()).json()).snapshot).toMatchObject({
      sequence: 16,
      runs: 104,
      wickets: 2,
      overs: "12.6",
    });
  });

  it("advance reports the frame index and reset returns to frame 0", async () => {
    expect(await (await advance()).json()).toEqual({ frame: 1 });
    await advanceTo(4);
    expect(await (await fetch(`${fake.url}/control/reset`, { method: "POST" })).json()).toEqual({ frame: 0 });
    expect((await (await score()).json()).snapshot.sequence).toBe(14);
  });

  it("auto-advance walks the frames on a timer until the last one", async () => {
    const demo = await startFakeProviderB({ autoAdvanceMs: 10 });
    try {
      await vi.waitFor(async () => {
        const res = await fetch(`${demo.url}/provider/matches/b-match-1001/score`);
        expect((await res.json()).snapshot?.sequence).toBe(16);
      });
    } finally {
      await demo.stop();
    }
  });

  it("returns 404 for a match it does not know", async () => {
    const res = await fetch(`${fake.url}/provider/matches/b-match-9999/score`);
    expect(res.status).toBe(404);
  });
});
