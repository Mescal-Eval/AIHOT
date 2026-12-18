// Chart interval aggregation on hand-worked rows: buckets from bars stamped where they closed (the
// 10:35 row covers 10:30–10:35), which buckets count as closed, which daily bar has closed by a
// given clock, and Beijing-Monday weekly buckets from daily bars across a week boundary.
import assert from "node:assert/strict";
import { test } from "node:test";
import { API_INTERVALS, bucketByMinutes, closedBuckets, dailyBarClosed, weeklyFromDaily } from "../backend/candles.ts";
import type { Bar } from "../backend/candles.ts";

const row = (iso: string, o: number, h: number, l: number, c: number, v: number | null = 10): Bar =>
  ({ ts: new Date(iso), open: o, high: h, low: l, close: c, volume: v });

test("bucketByMinutes merges bars into 15-minute buckets by the minute each closed: open first / close last / extremes kept", () => {
  // Stamped at their close: the 14:15 row (14:10–14:15) closes the 14:00 bucket, the 14:30 row the 14:15 one.
  const out = bucketByMinutes([
    row("2026-12-01T14:15:00+08:00", 100, 101, 99, 100.5),
    row("2026-12-01T14:20:00+08:00", 100.5, 103, 100, 102),   // 14:15 bucket: high 103 wins
    row("2026-12-01T14:25:00+08:00", 102, 102.5, 98.5, 99),   // 14:15 bucket: low 98.5 wins
    row("2026-12-01T14:30:00+08:00", 99, 100, 98, 99.5),      // 14:15 bucket: low 98 wins, close 99.5
    row("2026-12-01T14:35:00+08:00", 99.5, 101, 99, 100),     // 14:30 bucket
  ], 15);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { ts: new Date("2026-12-01T14:00:00+08:00"), open: 100, high: 101, low: 99, close: 100.5, volume: 10 });
  assert.deepEqual(out[1], { ts: new Date("2026-12-01T14:15:00+08:00"), open: 100.5, high: 103, low: 98, close: 99.5, volume: 30 });
  assert.deepEqual(out[2], { ts: new Date("2026-12-01T14:30:00+08:00"), open: 99.5, high: 101, low: 99, close: 100, volume: 10 });
});

test("a bar stamped on a bucket's boundary closes the bucket before it, never opens the next", () => {
  // Hourly buckets: 09:05 … 10:00 close the 09:00 bucket; the 10:05 row opens the next.
  const stamps = ["09:05", "09:10", "09:15", "09:20", "09:25", "09:30", "09:35", "09:40", "09:45", "09:50", "09:55", "10:00", "10:05"];
  const out = bucketByMinutes(stamps.map((clock, i) => row(`2026-12-01T${clock}:00+08:00`, 1, 2, 0, i)), 60);
  assert.deepEqual(out.map((b) => b.ts.toISOString()), [new Date("2026-12-01T09:00:00+08:00").toISOString(), new Date("2026-12-01T10:00:00+08:00").toISOString()]);
  assert.equal(out[0]!.close, 11, "the 10:00 row is the bucket's last");
  assert.equal(out[0]!.volume, 120, "all twelve rows are in it");
});

test("closedBuckets leaves out the bucket a fetched series is still building, and stamps what it returns at the close", () => {
  // 15-minute buckets: 09:05 … 09:15 make the 09:00 one, 09:20 … 09:30 the 09:15 one.
  const rows = ["09:05", "09:10", "09:15", "09:20", "09:25", "09:30"].map((clock) => row(`2026-12-01T${clock}:00+08:00`, 1, 2, 0, 3, 5));
  const closed = [new Date("2026-12-01T09:15:00+08:00").toISOString(), new Date("2026-12-01T09:30:00+08:00").toISOString()];
  // A fetched series: its newest row (09:30) is still forming, so the 09:15 bucket is not closed.
  assert.deepEqual(closedBuckets(rows, 15, false).map((b) => b.ts.toISOString()), closed.slice(0, 1));
  assert.equal(closedBuckets(rows, 15, false)[0]!.volume, 15);
  // Final rows (the rolled-up hourly ones): a bucket stays once a row closed at its end.
  assert.deepEqual(closedBuckets(rows, 15, true).map((b) => b.ts.toISOString()), closed);
  assert.deepEqual(closedBuckets(rows.slice(0, 5), 15, true).map((b) => b.ts.toISOString()), closed.slice(0, 1), "09:25 has not closed the 09:15 bucket");
  assert.deepEqual(closedBuckets([], 15, true), []);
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

test("dailyBarClosed reads a daily bar as closed from 07:00 the day after its date, on a machine in any zone, once its row has been written since", () => {
  const yesterday = new Date("2026-12-16T00:00:00+08:00");
  const nightly = new Date("2026-12-17T07:00:05+08:00");
  assert.equal(dailyBarClosed(yesterday, nightly, new Date("2026-12-17T06:59:00+08:00")), false, "the session ends 06:15 and the nightly job stores the bar at 07:00");
  assert.equal(dailyBarClosed(yesterday, nightly, new Date("2026-12-17T07:00:00+08:00")), true);
  assert.equal(dailyBarClosed(yesterday, new Date("2026-12-16T23:00:00Z"), new Date("2026-12-16T23:00:00Z")), true, "the same moment written in UTC");
  // A catch-up that wrote today's bar during the day does not make it a closed one.
  assert.equal(dailyBarClosed(new Date("2026-12-17T00:00:00+08:00"), new Date("2026-12-17T14:00:00+08:00"), new Date("2026-12-17T14:00:00+08:00")), false);
  assert.equal(dailyBarClosed(new Date("2026-12-15T00:00:00+08:00"), nightly, new Date("2026-12-17T03:00:00+08:00")), true, "older bars stay closed before 07:00");
  // The clock alone is not enough: the source lists the new day's row from 07:00 on, and a row nobody
  // has rewritten by the next morning is still that first snapshot.
  const snapshot = new Date("2026-12-16T07:00:05+08:00");
  assert.equal(dailyBarClosed(yesterday, snapshot, new Date("2026-12-17T14:00:00+08:00")), false, "not rewritten since the session ended");
  assert.equal(dailyBarClosed(yesterday, new Date("2026-12-17T15:00:00+08:00"), new Date("2026-12-17T15:00:00+08:00")), true, "the catch-up's rewrite counts");
  // A row from before the time of writing was recorded is read by the clock alone.
  assert.equal(dailyBarClosed(yesterday, null, new Date("2026-12-17T07:00:00+08:00")), true);
  assert.equal(dailyBarClosed(yesterday, null, new Date("2026-12-17T06:59:00+08:00")), false);
});

test("offered intervals list", () => {
  assert.deepEqual([...API_INTERVALS], ["1m", "5m", "15m", "60m", "4h", "1d", "1w"]);
});
