// The classic signals on synthetic bars with known shapes: a cross is read on the bar it happens
// and holds while it lasts, a breakout holds until a close comes back under the level it broke,
// and a signal's record is the bars read by its definition — after each signal, where the close
// stood a horizon later, against the same reading on every bar.
import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeOf, SETUPS, setupStates, setupStats, WARMUP_BARS } from "../backend/setups.ts";
import type { Bar } from "../backend/candles.ts";

/** One hourly bar per close, stamped where it closed; a bar's open, high and low sit on its close. */
const bars = (closes: number[]): Bar[] => closes.map((close, i) => ({ ts: new Date(Date.UTC(2026, 0, 5, 0, i * 60)), open: close, high: close, low: close, close, volume: null }));
const state = (series: Bar[], key: string) => setupStates(series).find((s) => s.setup === key)!;
const flat = (count: number) => Array.from<number>({ length: count }).fill(100);

test("a cross is new on the bar it happens on and is counted as holding for every closed bar after it", () => {
  // Seventy flat bars, then a rise of one a bar: on the first rising bar (70) the five-bar average
  // is already above the twenty-bar one, where the bar before they were level.
  const rising = (after: number) => bars([...flat(70), ...Array.from({ length: 1 + after }, (_, i) => 101 + i)]);
  const fresh = state(rising(0), "ma_cross_up");
  assert.equal(fresh.status, "new");
  assert.equal(fresh.barsSince, 0);
  assert.equal(fresh.direction, "up");
  const held = state(rising(5), "ma_cross_up");
  assert.equal(held.status, "holding");
  assert.equal(held.barsSince, 5);
  // A market that never moves crosses nothing.
  assert.equal(state(bars(flat(80)), "ma_cross_up").status, null);
  // The other way round: a fall on the seventy-first bar.
  assert.equal(state(bars([...flat(70), 99]), "ma_cross_down").status, "new");
  // A trend that turned before the warm-up (bar 40 of 190) is still on, at its real age.
  const early = state(bars([...flat(40), ...Array.from({ length: 150 }, (_, i) => 101 + i)]), "ma_cross_up");
  assert.equal(early.status, "holding");
  assert.equal(early.barsSince, 149);
});

test("a breakout holds while the price stays beyond the level it broke, and ends when a close comes back under it", () => {
  assert.equal(state(bars([...flat(100), 101]), "breakout_up").status, "new");
  // 100.5 is no new twenty-bar high, but it is still above the 100 that was broken.
  const held = state(bars([...flat(100), 101, 100.5]), "breakout_up");
  assert.equal(held.status, "holding");
  assert.equal(held.barsSince, 1);
  assert.equal(state(bars([...flat(100), 101, 99.5]), "breakout_up").status, null, "a close back under the level ends it");
  assert.equal(state(bars([...flat(100), 101, 100.5, 101.5]), "breakout_up").status, "new", "a new twenty-bar high is a new breakout");
  assert.equal(state(bars([...flat(100), 99]), "breakout_down").status, "new");
});

test("twelve signals, each pointing to one side; a record nothing was judged on stays empty", () => {
  assert.equal(SETUPS.length, 12);
  assert.equal(new Set(SETUPS.map((s) => s.key)).size, 12);
  assert.equal(SETUPS.find((s) => s.key === "rsi_overbought")!.direction, "down", "an overbought reading points down");
  assert.equal(SETUPS.find((s) => s.key === "rsi_oversold")!.direction, "up");
  // A market that never moves: no signal, and a record in which nothing ever closed higher.
  const still = bars(flat(70));
  assert.equal(setupStates(still).length, 12);
  assert.ok(setupStates(still).every((s) => s.status === null && s.barsSince === null));
  assert.deepEqual(setupStats(still, 4).breakout_up, { samples: 0, hit: null, base: 0, leg: null, legBase: null, pre: null });
});

test("a signal's record is the bars read by its definition: after each breakout, where the close stood a horizon later, against every bar", () => {
  // A deterministic walk with a few runs, so that breakouts happen.
  let seed = 3;
  const step = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
  const closes: number[] = [3800];
  for (let i = 1; i < 600; i++) closes.push(closes.at(-1)! * (1 + step() * 0.01));
  const horizon = 4;
  const record = setupStats(bars(closes), horizon).breakout_up!;
  // The same reading, written out bar by bar.
  let events = 0;
  let hits = 0;
  let judged = 0;
  let upAfter = 0;
  let confirmed = 0;
  for (let i = WARMUP_BARS; i + horizon < closes.length; i++) {
    const up = closes[i + horizon]! > closes[i]!;
    judged++;
    if (up) upAfter++;
    // A breakout: the close is above the twenty highs before it, the close before it was not.
    if (closes[i]! > Math.max(...closes.slice(i - 20, i)) && closes[i - 1]! <= Math.max(...closes.slice(i - 21, i - 1))) {
      events++;
      if (up) hits++;
      // …and the five bars before it were already rising.
      if (closes[i]! > closes[i - 5]!) confirmed++;
    }
  }
  assert.ok(events > 5, `the walk broke out ${events} times`);
  const near = (actual: number | null, expected: number) => assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);
  assert.equal(record.samples, events);
  near(record.hit, (hits / events) * 100);
  near(record.base, (upAfter / judged) * 100);
  near(record.pre, (confirmed / events) * 100);
});

test("a record is thin under thirty signals, and stands off its base only by more than 3.2 standard errors", () => {
  assert.deepEqual(edgeOf({ samples: 12, hit: 70, base: 50 }), { thin: true, edge: null });
  // A hundred signals at 62% against 50%: the standard error is under five points, so twelve is more
  // than twice it — and not 3.2 times it. Sixty records are read at once, and at two, three stand off by luck.
  assert.deepEqual(edgeOf({ samples: 100, hit: 62, base: 50 }), { thin: false, edge: null });
  // Four hundred at 62%: the standard error is under two and a half points, and twelve clears 3.2 of them…
  assert.deepEqual(edgeOf({ samples: 400, hit: 62, base: 50 }), { thin: false, edge: "above" });
  // …while six off at four hundred does not, and does at sixteen hundred.
  assert.deepEqual(edgeOf({ samples: 400, hit: 44, base: 50 }), { thin: false, edge: null });
  assert.deepEqual(edgeOf({ samples: 1600, hit: 44, base: 50 }), { thin: false, edge: "below" });
  // Two of the five marks the page carried at two standard errors on 2026-12-18: neither clears the bar.
  assert.deepEqual(edgeOf({ samples: 97, hit: 60.82, base: 48.11 }), { thin: false, edge: null });
  assert.deepEqual(edgeOf({ samples: 279, hit: 45.16, base: 51.14 }), { thin: false, edge: null });
  assert.deepEqual(edgeOf({ samples: 100, hit: null, base: 50 }), { thin: false, edge: null });
});
