// Key levels and the key-point rules on synthetic bars with known shapes: a flat range then a jump
// must read as a breakout; a staircase must read as a golden cross; proximity and divergence rules
// fire only inside their margins. Levels come in hand-built so the rule margins are exact.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keyLevels } from "../backend/levels.ts";
import { runRules } from "../backend/rules.ts";
import { buildStance, sentimentScore, technicalScore } from "../backend/stance.ts";
import type { DailyCandle } from "../backend/candles.ts";
import type { LevelSet } from "../backend/levels.ts";
import type { Quote } from "../backend/providers/types.ts";

const day = (i: number): Date => new Date(Date.UTC(2026, 0, 1 + i, 4)); // 12:00 Beijing
const bars = (n: number, shape: (i: number) => { close: number; high: number; low: number }): DailyCandle[] =>
  Array.from({ length: n }, (_, i) => {
    const s = shape(i);
    return { ts: day(i), open: s.close, high: s.high, low: s.low, close: s.close, volume: null };
  });

// Levels come in the shape production builds them: resistance far→near (nearest last), support
// near→far (nearest first); the rules read nearest as resistance.at(-1) / support[0].
const LEVELS: LevelSet = {
  symbol: "TEST", day: "2026-01-30", reference: 100,
  resistance: [{ price: 110, kind: "整数关口", weight: 3 }, { price: 105, kind: "20日高点", weight: 2 }],
  support: [{ price: 95, kind: "20日低点", weight: 2 }, { price: 90, kind: "整数关口", weight: 1 }],
  pivot: 100,
};

const quote = (price: number, previousClose = 100, open = 100): Quote => ({
  symbol: "TEST", price, open, high: price, low: Math.min(open, price), previousClose, quoteAt: new Date(), sourceName: "test",
});

/** A flat 100 range (30 bars) so ATR is small and known: every bar high 101 / low 99 → ATR 2. */
const FLAT = bars(30, () => ({ close: 100, high: 101, low: 99 }));

test("levels: reference is the last close, sides are split around it, capped at three", () => {
  // 40 flat bars plus a final close of 100.5.
  const list = bars(41, (i) => (i < 40 ? { close: 100, high: 102, low: 98 } : { close: 100.5, high: 103, low: 99 }));
  const levels = keyLevels("XAUUSD", "2026-02-10", list, 50)!;
  assert.equal(levels.reference, 100.5);
  assert.ok(levels.resistance.length <= 3 && levels.support.length <= 3);
  for (const l of levels.resistance) assert.ok(l.price > 100.5, `resistance ${l.price}`);
  for (const l of levels.support) assert.ok(l.price < 100.5, `support ${l.price}`);
  assert.ok(levels.pivot !== null);
  // Too little history → no levels.
  assert.equal(keyLevels("XAUUSD", "2026-02-10", list.slice(0, 10), 50), null);
});

test("breakout fires past the nearest resistance with an ATR margin", () => {
  const fired = runRules({ symbol: "XAUUSD", quote: quote(106.5), bars: FLAT, levels: LEVELS, roundStep: null });
  const breakout = fired.find((a) => a.rule === "breakout");
  assert.ok(breakout, `rules fired: ${fired.map((a) => a.rule).join(",")}`);
  assert.equal(breakout!.direction, "up");
  assert.equal(breakout!.strength, 3);
  assert.equal(breakout!.level, 105);
  // A wick just above the level is not a call: 105.2 is inside 105 + 0.15×ATR(≈0.24… wait ATR here is 2 → margin 0.3).
  const shy = runRules({ symbol: "XAUUSD", quote: quote(105.2), bars: FLAT, levels: LEVELS, roundStep: null });
  assert.ok(!shy.some((a) => a.rule === "breakout"), "0.2 above the level is inside the margin");
});

test("breakdown fires under the nearest support; big_move reads the quote change", () => {
  const down = runRules({ symbol: "XAUUSD", quote: quote(93, 100), bars: FLAT, levels: LEVELS, roundStep: null });
  assert.ok(down.some((a) => a.rule === "breakdown" && a.direction === "down"));
  // +1.5% over the previous close crosses the 1% threshold.
  const moved = runRules({ symbol: "XAUUSD", quote: quote(101.5, 100), bars: FLAT, levels: LEVELS, roundStep: null });
  const big = moved.filter((a) => a.rule === "big_move");
  assert.ok(big.length >= 1 && big.every((a) => a.direction === "up"));
  // A quiet quote fires neither.
  const quiet = runRules({ symbol: "XAUUSD", quote: quote(100.2, 100), bars: FLAT, levels: LEVELS, roundStep: null });
  assert.ok(!quiet.some((a) => a.rule === "big_move" || a.rule === "breakout" || a.rule === "breakdown"));
});

test("ma cross reads a V: the upturn crosses golden at the last bar, the downturn crosses dead", () => {
  // 10 flat, 10 falling, 8 recovering: the 5-day mean overtakes the 20-day exactly on the last bar
  // (hand-checked: now +0.95, previous −0.15).
  const vShape = bars(28, (i) => {
    const close = i < 10 ? 100 : i < 20 ? 100 - (i - 9) : 90 + (i - 19);
    return { close, high: close + 0.5, low: close - 0.5 };
  });
  const golden = runRules({ symbol: "XAUUSD", quote: quote(vShape.at(-1)!.close), bars: vShape, levels: LEVELS, roundStep: null });
  assert.ok(golden.some((a) => a.rule === "ma_cross" && a.direction === "up"), golden.map((a) => a.rule).join(","));
  const lambdaShape = bars(28, (i) => {
    const close = i < 10 ? 100 : i < 20 ? 100 + (i - 9) : 110 - (i - 19);
    return { close, high: close + 0.5, low: close - 0.5 };
  });
  const dead = runRules({ symbol: "XAUUSD", quote: quote(lambdaShape.at(-1)!.close), bars: lambdaShape, levels: LEVELS, roundStep: null });
  assert.ok(dead.some((a) => a.rule === "ma_cross" && a.direction === "down"), dead.map((a) => a.rule).join(","));
  // A flat tape has no cross to report.
  const flat = runRules({ symbol: "XAUUSD", quote: quote(100), bars: FLAT, levels: LEVELS, roundStep: null });
  assert.ok(!flat.some((a) => a.rule === "ma_cross"));
});

test("near_level is context only (strength 1) and needs true proximity", () => {
  const near = runRules({ symbol: "XAUUSD", quote: quote(104.8), bars: FLAT, levels: LEVELS, roundStep: null });
  const context = near.filter((a) => a.rule === "near_level");
  assert.ok(context.length === 1 && context[0]!.strength === 1 && context[0]!.level === 105);
  const far = runRules({ symbol: "XAUUSD", quote: quote(103), bars: FLAT, levels: LEVELS, roundStep: null });
  assert.ok(!far.some((a) => a.rule === "near_level"));
});

test("dxy divergence fires when gold and the dollar move the same way", () => {
  const both = runRules({ symbol: "XAUUSD", quote: quote(101.5, 100), bars: FLAT, levels: LEVELS, roundStep: null, dxy: { changePercent: 0.5 } });
  assert.ok(both.some((a) => a.rule === "dxy_divergence"));
  // The usual hedge: gold up while the dollar falls is not an anomaly.
  const normal = runRules({ symbol: "XAUUSD", quote: quote(101.5, 100), bars: FLAT, levels: LEVELS, roundStep: null, dxy: { changePercent: -0.5 } });
  assert.ok(!normal.some((a) => a.rule === "dxy_divergence"));
});

test("stance: rising tape leans positive, falling negative, sentiment needs coverage", () => {
  const upBars = bars(80, (i) => ({ close: 100 + i * 0.5, high: 100 + i * 0.5 + 0.5, low: 100 + i * 0.5 - 0.5 }));
  const upLevels = keyLevels("XAUUSD", "2026-01-30", upBars, null)!;
  const up = technicalScore(upBars, upLevels)!;
  assert.ok(up > 0, `up stance ${up}`);
  const downBars = bars(80, (i) => ({ close: 140 - i * 0.5, high: 140 - i * 0.5 + 0.5, low: 140 - i * 0.5 - 0.5 }));
  const downLevels = keyLevels("XAUUSD", "2026-01-30", downBars, null)!;
  const down = technicalScore(downBars, downLevels)!;
  assert.ok(down < 0, `down stance ${down}`);
  const now = new Date("2026-01-30T12:00:00+08:00");
  // One article: the score is its direction value; confidence only weighs it against other entries.
  const bullish = [{ direction: "bullish" as const, confidence: 0.9, classifiedAt: now }];
  assert.equal(sentimentScore(bullish, now).score, 1);
  assert.equal(sentimentScore(bullish, now).coverage, 1);
  const mixed = [...bullish, { direction: "bearish" as const, confidence: 0.9, classifiedAt: now }];
  assert.equal(sentimentScore(mixed, now).score, 0);
  const lean = [...bullish, { direction: "bearish" as const, confidence: 0.5, classifiedAt: now }];
  assert.ok(sentimentScore(lean, now).score > 0);
  const combined = buildStance("XAUUSD", "2026-01-30", upBars, upLevels, bullish, now)!;
  assert.ok(combined.reasons.length >= 3);
  // Two classified articles cannot outvote the tape (weights need five).
  const against = buildStance("XAUUSD", "2026-01-30", downBars, downLevels, bullish, now)!;
  assert.notEqual(against.stance, "bullish");
});
