// India vs Australia, as Provider B tells it. B numbers its own sequences.
// A frame with `error` makes both endpoints answer with that HTTP status.
const live = { revision: 1, status: "live", innings: 1 };
const s14 = { ...live, sequence: 14, runs: 94, wickets: 2, overs: "12.3" };
const s15 = { ...live, sequence: 15, runs: 98, wickets: 2, overs: "12.4" };
const s16 = { ...live, sequence: 16, runs: 104, wickets: 2, overs: "12.6" };

const b123 = {
  ballId: "inn1-12.3",
  sequence: 75,
  revision: 1,
  innings: 1,
  over: 12,
  ball: 3,
  text: "Short of a length, nudged to midwicket for a single.",
  occurredAt: "2026-10-22T14:02:40.000Z",
};
const b124 = {
  ballId: "inn1-12.4",
  sequence: 76,
  revision: 1,
  innings: 1,
  over: 12,
  ball: 4,
  text: "Full and straight, driven to long-on for four.",
  occurredAt: "2026-10-22T14:03:11.000Z",
};

type Frame = { snapshot: object; items: object[] } | { error: number };

export const frames: Frame[] = [
  /* 0 start          */ { snapshot: { ...s14, asOf: "2026-10-22T14:02:40.000Z" }, items: [b123] },
  /* 1 unchanged      */ { snapshot: { ...s14, asOf: "2026-10-22T14:02:40.000Z" }, items: [b123] },
  /* 2 newer score    */ { snapshot: { ...s15, asOf: "2026-10-22T14:03:11.000Z" }, items: [b123] },
  /* 3 new commentary */ { snapshot: { ...s15, asOf: "2026-10-22T14:03:11.000Z" }, items: [b123, b124] },
  /* 4 stale, fresh asOf */ { snapshot: { ...s14, asOf: "2026-10-22T14:03:40.000Z" }, items: [b123, b124] },
  /* 5 temporary error */ { error: 503 },
  /* 6 recovered, last */ { snapshot: { ...s16, asOf: "2026-10-22T14:04:05.000Z" }, items: [b123, b124] },
];
