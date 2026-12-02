// Chart interval aggregation on hand-worked rows: 15m buckets from 5m bars (including the partial
// trailing bucket), and Beijing-Monday weekly buckets from daily bars across a week boundary.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bucketByMinutes, weeklyFromDaily, API_INTERVALS } from "../backend/candles.ts";
import type { ChartCandle } from "../backend/candles.ts";

const row = (iso: string, o: number, h: number, l: number, c: number, v: number | null = 10): ChartCandle =>
  ({ ts: new Date(iso), open: o, high: h, low: l, close: c, volume: v });

test("bucketByMinutes merges into 15-minute buckets, open first / close last / extremes kept", () => {
  const out = bucketByMinutes([
    row("2026-12-01T14:00:00+08:00", 100, 101, 99, 100.5),
    row("2026-12-01T14:05:00+08:00", 100.5, 103, 100, 102),   // same bucket: high 103 wins
    row("2026-12-01T14:10:00+08:00", 102, 102.5, 98.5, 99),   // same bucket: low 98.5 wins, close 99
    row("2026-12-01T14:15:00+08:00", 99, 100, 98, 99.5),      // next bucket
  ], 15);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { ts: new Date("2026-12-01T14:00:00+08:00"), open: 100, high: 103, low: 98.5, close: 99, volume: 30 });
  assert.equal(out[1]!.close, 99.5);
});

test("weeklyFromDaily buckets by Beijing Monday, spanning the week boundary", () => {
  // 2026-11-30 is Monday; 12-01/12-03 the same week; 12-07 the next Monday.
  const out = weeklyFromDaily([
    row("2026-11-27T00:00:00+08:00", 100, 102, 99, 101),
    row("2026-11-30T00:00:00+08:00", 101, 105, 100, 104),
    row("2026-12-01T00:00:00+08:00", 104, 106, 103, 105),
    row("2026-12-03T00:00:00+08:00", 105, 107, 102, 103),
    row("2026-12-07T00:00:00+08:00", 103, 104, 101, 102),
  ]);
  assert.equal(out.length, 3);
  // The prior Friday stands alone as its own (partial) week starting Monday 11-23 Beijing.
  assert.equal(out[0]!.ts.toISOString(), new Date("2026-11-23T00:00:00+08:00").toISOString());
  assert.deepEqual(out[1], { ts: new Date("2026-11-30T00:00:00+08:00"), open: 101, high: 107, low: 100, close: 103, volume: 30 });
  assert.equal(out[2]!.close, 102);
});

test("offered intervals list", () => {
  assert.deepEqual([...API_INTERVALS], ["1m", "5m", "15m", "60m", "1d", "1w"]);
});
