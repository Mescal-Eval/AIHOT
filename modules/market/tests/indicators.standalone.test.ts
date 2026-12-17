// The indicator math on sequences with hand-worked answers: the levels, the rules and the stance
// all sit on these functions, so a wrong seed here poisons everything downstream.
import assert from "node:assert/strict";
import { test } from "node:test";
import { atr, atrSeries, bollinger, bollingerSeries, correlation, donchian, drawdown, ema, kdjSeries, macd, macdHistogramSeries, momentum, realizedVol, rsi, rsiSeries, sma, smaSeries, touches } from "../backend/indicators.ts";
import type { DailyCandle } from "../backend/candles.ts";

const bar = (close: number, high = close, low = close): DailyCandle => ({ ts: new Date(0), open: close, high, low, close, volume: null });

test("sma and ema over plain sequences", () => {
  assert.equal(sma([1, 2, 3, 4, 5], 5), 3);
  assert.equal(sma([1, 2, 3], 5), null);
  assert.equal(sma([10, 20, 30], 2), 25);
  // EMA(3) of 1..6: seed 2, then k = 0.5: 2 + 0.5×(4−2)=3, 3 + 0.5×(5−3)=4, 4 + 0.5×(6−4)=5.
  assert.equal(ema([1, 2, 3, 4, 5, 6], 3), 5);
  assert.equal(ema([1], 3), null);
});

test("rsi: all gains pin at 100, all losses at 0, mixed lands between", () => {
  const up = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(rsi(up), 100);
  const down = Array.from({ length: 20 }, (_, i) => 20 - i);
  assert.equal(rsi(down), 0);
  const mixed = [10, 11, 10.5, 11.5, 11, 12, 11.5, 12.5, 12, 13, 12.5, 13.5, 13, 14, 13.5, 14.5, 14, 15, 14.5, 15.5, 15];
  const value = rsi(mixed)!;
  assert.ok(value > 50 && value < 100, `mixed rsi ${value}`);
});

test("macd histogram signs follow the trend change", () => {
  // An accelerating rise: the line runs ahead of its own signal, so the histogram is positive.
  const up = Array.from({ length: 40 }, (_, i) => 100 + i * i * 0.05);
  const macdUp = macd(up)!;
  assert.ok(macdUp.macd > macdUp.signal, "in an uptrend the line leads the signal");
  assert.ok(macdUp.histogram > 0);
  // The same series rolling over turns the histogram negative.
  const turn = Array.from({ length: 40 }, (_, i) => (i < 30 ? 100 + i * i * 0.05 : up[29]! - (i - 29) * 2.5));
  const macdTurn = macd(turn)!;
  assert.ok(macdTurn.histogram < macdUp.histogram);
  // A steady linear trend leaves line ≈ signal: the histogram stays near zero (± half a step).
  const linear = Array.from({ length: 40 }, (_, i) => 100 + i);
  assert.ok(Math.abs(macd(linear)!.histogram) < 0.5);
});

test("atr reads the true range including gaps", () => {
  // Flat 100s, then a bar 102 high / 97 low over a previous close of 100: TR = max(5, 2, 3) = 5.
  const bars = Array.from({ length: 15 }, () => bar(100));
  bars.push({ ts: new Date(0), open: 100, high: 102, low: 97, close: 101, volume: null });
  const value = atr(bars, 14)!;
  // 14 flat bars (TR 0) and one TR 5: first average 5/14, Wilder pass keeps ≈ 5/14 × (value × 13 + 5)/14.
  assert.ok(value > 0 && value < 1, `atr ${value}`);
  assert.equal(atr(bars.slice(0, 14), 14), null);
});

test("donchian bounds exclude the current bar", () => {
  const bars = Array.from({ length: 21 }, (_, i) => bar(100, 101 + i, 99 - i));
  const d = donchian(bars, 20)!;
  assert.equal(d.upper, 120); // highest of the first 20 bars (101..120), the 21st (121) excluded
  assert.equal(d.lower, 80);
  assert.equal(donchian(bars.slice(0, 19), 20), null);
});

test("bollinger bands sit k deviations around the mean", () => {
  const b = bollinger([10, 10, 10, 10], 4, 2)!;
  assert.equal(b.middle, 10);
  assert.equal(b.upper, 10);
  const b2 = bollinger([8, 10, 12, 10], 4, 2)!;
  // mean 10, population sd = 1.414…, upper ≈ 12.83.
  assert.ok(Math.abs(b2.upper - (10 + 2 * Math.sqrt(2))) < 1e-9);
  assert.equal(bollinger([1, 2], 4), null);
});

test("realizedVol, drawdown, momentum and correlation", () => {
  assert.equal(realizedVol([1, 1, 1, 1], 3), 0);
  const closes = [100, 110, 120, 90, 80];
  assert.equal(drawdown(closes, 5), ((80 - 120) / 120) * 100);
  assert.equal(momentum(closes, 4), ((80 - 100) / 100) * 100);
  assert.equal(correlation([1, 2, 3, 4, 5], [2, 4, 6, 8, 10], 5), 1);
  assert.equal(correlation([1, 2, 3, 4, 5], [10, 8, 6, 4, 2], 5), -1);
  assert.equal(correlation([1, 2, 3], [1, 2, 3, 4, 5], 5), null);
});

test("touches counts closes within tolerance", () => {
  const closes = [100, 100.4, 101, 99.6, 100.2, 105];
  assert.equal(touches(closes, 100, 0.5), 4);
  assert.equal(touches(closes, 100, 0.1), 1);
});

// ── The series the signal table reads on every time frame ─────────────────────────────────────

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9 * Math.max(1, Math.abs(expected)), `${actual} vs ${expected}`);

test("every series ends where its single reading does, so the signal table and the daily rules never disagree", () => {
  const closes = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 5) * 4 + i * 0.05);
  const bars = closes.map((close, i) => ({ ...bar(close, close + 1, close - 1), ts: new Date(i * 3_600_000) }));
  // The running sum of the series and the one-off sum differ in the last bits.
  near(smaSeries(closes, 20).at(-1)!, sma(closes, 20)!);
  assert.equal(rsiSeries(closes).at(-1)!, rsi(closes));
  assert.equal(macdHistogramSeries(closes).at(-1)!, macd(closes)!.histogram);
  assert.equal(atrSeries(bars).at(-1)!, atr(bars));
  near(bollingerSeries(closes).at(-1)!.upper, bollinger(closes)!.upper);
  near(bollingerSeries(closes).at(-1)!.lower, bollinger(closes)!.lower);
  // Nothing is read before there is enough behind it: 20 closes for an average or a band (the
  // twentieth index carries the first), 15 for the RSI and 15 bars for the ATR, and MACD's signal
  // line nine bars after its slow average.
  assert.equal(smaSeries(closes, 20)[18], null);
  assert.notEqual(smaSeries(closes, 20)[19], null);
  assert.equal(rsiSeries(closes)[13], null);
  assert.notEqual(rsiSeries(closes)[14], null);
  assert.equal(macdHistogramSeries(closes)[32], null);
  assert.notEqual(macdHistogramSeries(closes)[33], null);
  assert.equal(atrSeries(bars)[13], null);
  assert.notEqual(atrSeries(bars)[14], null);
  assert.equal(bollingerSeries(closes)[18], null);
  assert.notEqual(bollingerSeries(closes)[19], null);
});

test("kdj follows the close's place in the last nine bars: a rising run lifts K over D, a fall turns it under, flat bars leave both at 50", () => {
  const closes = [...Array.from({ length: 30 }, (_, i) => 100 + i), ...Array.from({ length: 30 }, (_, i) => 130 - i)];
  const kdj = kdjSeries(closes.map((close, i) => ({ ...bar(close), ts: new Date(i * 3_600_000) })));
  assert.equal(kdj[7], null);
  assert.notEqual(kdj[8], null, "read once nine bars exist");
  // Rising: every close is the nine bars' high, so K climbs toward 100 and leads D.
  assert.ok(kdj[20]!.k > kdj[20]!.d && kdj[20]!.k > 90);
  // Falling: every close is the low, so K sinks toward 0 and drops under D.
  assert.ok(kdj.at(-1)!.k < kdj.at(-1)!.d && kdj.at(-1)!.k < 10);
  assert.deepEqual(kdjSeries(Array.from({ length: 20 }, () => bar(100))).at(-1), { k: 50, d: 50 });
});
