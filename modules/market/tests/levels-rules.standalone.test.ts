// Key levels and the key-point rules on synthetic bars with known shapes: a flat range then a jump
// must read as a breakout; a staircase must read as a golden cross; proximity and divergence rules
// fire only inside their margins. Levels come in hand-built so the rule margins are exact.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keyLevels, clusterLevels } from "../backend/levels.ts";
import { bigMoveThreshold, reArmedSince, reviewBreakouts, runMacroRules, runRules } from "../backend/rules.ts";
import { goldSilverRatio, interpretCot, parseFredCsv, recentEvents, upcomingEvents } from "../backend/macro.ts";
import { addDays, beijingDate } from "@aihot/contracts/time";
import { buildStance, sentimentScore, technicalScore, technicalVotes } from "../backend/stance.ts";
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

test("levels: the pivots and the range bounds come off the newest closed bar, the session before the day", () => {
  // 59 quiet bars, then a wide last session: its range sets the pivots and its high is the 20-day high.
  const list = bars(60, (i) => (i < 59 ? { close: 100, high: 101, low: 99 } : { close: 100, high: 105, low: 99 }));
  const levels = keyLevels("XAUUSD", "2026-03-01", list, null)!;
  const at = (price: number) => [...levels.resistance, ...levels.support].find((l) => Math.abs(l.price - price) < 1e-3);
  // Pivot (105 + 99 + 100) / 3; R1 = 2 × pivot − low; S1 = 2 × pivot − high; R2 / S2 one range out.
  assert.ok(Math.abs(levels.pivot! - 101.3333) < 1e-3, `pivot ${levels.pivot}`);
  assert.equal(levels.resistance.at(-1)!.kind, "阻力R1");
  assert.ok(Math.abs(levels.resistance.at(-1)!.price - 103.6667) < 1e-3, `R1 ${levels.resistance.at(-1)!.price}`);
  assert.ok(at(107.3333)?.kind === "阻力R2" && at(97.6667)?.kind === "支撑S1" && at(95.3333)?.kind === "支撑S2");
  assert.ok(at(105)?.kind === "20日高点", "the newest session's high is in the 20-day range");
  assert.ok(at(99)?.kind === "20日低点", "the newest session's low is in the 20-day range");
});

test("levels: a mean the price sits on is dropped alone; the line just past it is still a level", () => {
  // ATR ≈ 1.96 (tolerance ≈ 0.78, margin ≈ 0.39): the 5-, 10- and 20-day means sit at 100.03–100.1,
  // inside the margin around the 100.3 close. The last bar's R1 (101.2) reports with its high (101).
  const list = bars(40, (i) => (i < 36 ? { close: 100, high: 101, low: 99 } : i < 38 ? { close: 100.1, high: 101, low: 99 } : i === 38 ? { close: 100.1, high: 100.9, low: 99.5 } : { close: 100.3, high: 101, low: 99 }));
  const levels = keyLevels("XAUUSD", "2026-02-10", list, 50)!;
  for (const l of [...levels.resistance, ...levels.support]) assert.ok(Math.abs(l.price - 100.3) > 0.39, `level inside the margin: ${l.price}`);
  const nearest = levels.resistance.at(-1)!;
  assert.equal(nearest.kind, "20日高点");
  assert.ok(Math.abs(nearest.price - 101) < 0.01, `nearest resistance ${nearest.price}`);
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
  // Context only: a cross is listed, not sent to the model for a comment.
  assert.equal(golden.find((a) => a.rule === "ma_cross")!.strength, 1);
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
  const up = technicalScore(upBars)!;
  assert.ok(up > 0, `up stance ${up}`);
  const downBars = bars(80, (i) => ({ close: 140 - i * 0.5, high: 140 - i * 0.5 + 0.5, low: 140 - i * 0.5 - 0.5 }));
  const downLevels = keyLevels("XAUUSD", "2026-01-30", downBars, null)!;
  const down = technicalScore(downBars)!;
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

test("the daily score is a direction background: no vote, and so no score, reads lower on a higher close", () => {
  // A wandering tape; then its last bar is re-priced. Every step of the way from 4% below to 4%
  // above: each line the price crosses is where the earlier reading of "where it sits between the
  // nearest support and resistance" jumped backwards, as the line it passed turned from resistance
  // into support. Votes are checked one by one: a single backwards vote hides in a seven-vote mean.
  const wander = bars(160, (i) => {
    const close = 200 + i * 0.2 + Math.sin(i / 4) * 5;
    return { close, high: close + 1, low: close - 1 };
  });
  const last = wander.at(-1)!;
  const shocked = (shock: number) => {
    const close = last.close * (1 + shock);
    return [...wander.slice(0, -1), { ...last, close, high: Math.max(last.high, close), low: Math.min(last.low, close) }];
  };
  const shocks = Array.from({ length: 101 }, (_, i) => -0.04 + i * 0.0008);
  const readings = shocks.map((s) => technicalVotes(shocked(s))!);
  for (const key of Object.keys(readings[0]!) as Array<keyof typeof readings[0]>) {
    for (let i = 1; i < readings.length; i++) {
      // Clamped votes may hold a step level (every vote is at its ceiling on a big enough jump); none may go back.
      assert.ok(readings[i]![key] >= readings[i - 1]![key], `${key} at ${((shocks[i - 1]!) * 100).toFixed(2)}% → ${((shocks[i]!) * 100).toFixed(2)}%: ${readings[i - 1]![key].toFixed(3)} → ${readings[i]![key].toFixed(3)}`);
    }
  }
  const scores = shocks.map((s) => technicalScore(shocked(s))!);
  assert.ok(scores[0]! < 0 && scores.at(-1)! > 0, `from ${scores[0]!.toFixed(3)} to ${scores.at(-1)!.toFixed(3)}`);
});

test("the same five-day run is weaker evidence on a wild tape than on a calm one", () => {
  // Two tapes end with the same five rising days of 1 each; before them one barely moves, the other
  // swings by 25 every day.
  const tape = (swing: number) => bars(130, (i) => {
    const close = i < 125 ? 300 + (i % 2 ? swing : -swing) : 300 + (i - 124);
    return { close, high: close + 1, low: close - 1 };
  });
  const calm = technicalVotes(tape(0.1))!;
  const wild = technicalVotes(tape(12.5))!;
  assert.equal(calm.momentum, 1, "a run this size is among the calm tape's strongest");
  assert.ok(wild.momentum > 0 && wild.momentum < 0.75, `the same run on the wild tape: ${wild.momentum}`);
  assert.ok(technicalScore(tape(0.1))! > technicalScore(tape(12.5))!, "and so is the whole reading");
});

test("rules read off stored data fire once per data point; live-price rules carry no key", () => {
  const live = runRules({ symbol: "XAUUSD", symbolName: "伦敦金现", quote: quote(106.5), bars: FLAT, levels: LEVELS, roundStep: null });
  assert.equal(live.find((a) => a.rule === "breakout")!.key, null);
  assert.ok(live.find((a) => a.rule === "breakout")!.title.startsWith("伦敦金现突破"), "titles read the display name");
  assert.ok(runRules({ symbol: "XAUUSD", quote: quote(101.5), bars: FLAT, levels: LEVELS, roundStep: null })
    .filter((a) => a.rule === "big_move").every((a) => a.key === null && (a.variant === "day_change" || a.variant === "from_open")));
  // Proximity to one level is news once a day: the key names the level and the Beijing day.
  const near = (at: string) => runRules({ symbol: "XAUUSD", quote: { ...quote(104.5), quoteAt: new Date(at) }, bars: FLAT, levels: LEVELS, roundStep: null })
    .find((a) => a.rule === "near_level")!;
  assert.equal(near("2026-12-03T02:00:00Z").key, "near_level:neutral:105.00:2026-12-03");
  assert.equal(near("2026-12-03T17:00:00Z").key, "near_level:neutral:105.00:2026-12-04");
});

test("a live-price rule fires again only after the tape went back to rest", () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 11, 3, hour));
  const firedAt = at(2);
  const above = [{ ts: at(3), close: 106 }, { ts: at(4), close: 107 }];
  const backInside = [...above, { ts: at(5), close: 104 }];
  const rest = (c: number) => c < 105;
  assert.ok(!reArmedSince(firedAt, above, rest), "still beyond the level: no second call");
  assert.ok(reArmedSince(firedAt, backInside, rest));
  assert.ok(reArmedSince(null, above, rest), "never fired: may fire");
});

test("macro rules name their data point", () => {
  const input = { cot: [], premiumPercent: null, price: 3660, today: "2026-12-03", realYield: [{ day: "2026-12-01", value: 2.78 }, { day: "2026-12-02", value: 2.88 }] };
  const rates = runMacroRules(input);
  assert.equal(rates[0]!.key, "real_yield_jump:down:2026-12-02");
  const premium = runMacroRules({ ...input, realYield: [], premiumPercent: 2.1 });
  assert.equal(premium[0]!.key, "shfe_premium:up:2026-12-03");
});

test("a FRED holiday publishes an empty value: no observation, and never a zero rate", () => {
  // The shape fredgraph.csv returns (captured 2026-12-04): Thanksgiving has a date and nothing after the comma.
  const rows = parseFredCsv("observation_date,DFII10\n2026-11-25,2.73\n2026-11-26,\n2026-11-27,2.79\n");
  assert.deepEqual(rows, [{ day: "2026-11-25", value: 2.73 }, { day: "2026-11-27", value: 2.79 }]);
  // With the holiday kept as a zero the rule would read a 273bp fall and a 279bp rise across it.
  const rates = runMacroRules({ cot: [], premiumPercent: null, price: 3660, today: "2026-11-27", realYield: rows });
  assert.equal(rates.length, 0);
});

test("data calendar: this month's releases are listed, on weekdays, from the Beijing date", () => {
  const events = upcomingEvents(new Date("2026-12-03T02:00:00Z"));
  assert.ok(events.some((e) => e.day === "2026-12-04" && e.label === "非农就业"), "first Friday's payrolls");
  assert.ok(events.some((e) => e.day === "2026-12-09" && e.label === "FOMC 利率决议" && e.exact));
  assert.equal(events.find((e) => e.label === "CPI 通胀数据")!.day, "2026-12-09");
  assert.deepEqual(events.map((e) => e.day), [...events].map((e) => e.day).sort(), "nearest first");
  for (const e of events) {
    assert.ok(e.day >= beijingDate(new Date("2026-12-03T02:00:00Z")));
    assert.ok(!["0", "6"].includes(String(new Date(`${e.day}T00:00:00Z`).getUTCDay())), `${e.label} on a weekend: ${e.day}`);
  }
  // The Fed's list does not stop at the end of the year.
  const nextYear = upcomingEvents(new Date("2026-12-10T00:00:00Z"));
  assert.ok(nextYear.some((e) => e.day === "2027-01-27" && e.label === "FOMC 利率决议"));
});

test("data calendar: a US release is listed at its Beijing moment", () => {
  // Winter: US Eastern Time is UTC−5, Beijing is 13 hours ahead.
  const winter = upcomingEvents(new Date("2026-12-03T02:00:00Z"));
  assert.deepEqual(winter.find((e) => e.label === "FOMC 利率决议")!.beijing, { day: "2026-12-10", time: "03:00" });
  assert.deepEqual(winter.find((e) => e.label === "非农就业")!.beijing, { day: "2026-12-04", time: "21:30" });
  // Over US daylight time the gap is 12 hours.
  const summer = upcomingEvents(new Date("2026-06-01T00:00:00Z"));
  assert.deepEqual(summer.find((e) => e.label === "FOMC 利率决议")!.beijing, { day: "2026-06-18", time: "02:00" });
  assert.deepEqual(summer.find((e) => e.label === "非农就业")!.beijing, { day: "2026-06-05", time: "20:30" });
  // In the order they happen, and listed until they have happened on the Beijing clock.
  const moments = winter.map((e) => `${e.beijing.day} ${e.beijing.time}`);
  assert.deepEqual(moments, [...moments].sort());
  const evening = upcomingEvents(new Date("2026-12-04T14:00:00Z"));
  assert.ok(!evening.some((e) => e.day === "2026-12-04"), "非农 at 21:30 is past by 22:00");
});

test("data calendar: a release stays the window of the hour after it, latest first", () => {
  // 非农 on 2026-12-04 at 21:30 Beijing is 13:30Z in winter.
  assert.deepEqual(recentEvents(new Date("2026-12-04T13:29:00Z")), [], "before the release nothing has happened");
  const justAfter = recentEvents(new Date("2026-12-04T13:40:00Z"));
  assert.deepEqual(justAfter.map((e) => [e.day, e.label]), [["2026-12-04", "非农就业"]]);
  // An hour after the release the window is past.
  assert.deepEqual(recentEvents(new Date("2026-12-04T14:31:00Z")), []);
});

test("gold/silver ratio: its own day's move, and where it sits in the last year", () => {
  // A year of daily closes at a flat 80, then gold running away from silver today.
  const history = Array.from({ length: 120 }, (_, i) => ({ gold: 3600 + i, silver: (3600 + i) / 80 }));
  const value = 3723.3 / 45.39;
  const today = goldSilverRatio(3723.3, 45.39, 3733.27, 45.9, history)!;
  assert.ok(Math.abs(today.value - value) < 1e-9);
  assert.ok(Math.abs(today.changePercent! - ((value / (3733.27 / 45.9)) - 1) * 100) < 1e-9);
  assert.equal(today.percentile, 100);
  assert.match(today.note, /偏强/);
  const low = goldSilverRatio(3600, 50, null, null, history)!;
  assert.equal(low.percentile, 0);
  assert.match(low.note, /偏弱/);
  // Too little history for a percentile to mean anything: the value is still given, with no note.
  const thin = goldSilverRatio(3723.3, 45.39, null, null, history.slice(0, 30))!;
  assert.equal(thin.percentile, null);
  assert.equal(thin.changePercent, null);
  assert.equal(thin.note, "");
  assert.equal(goldSilverRatio(3723.3, 0, null, null, history), null);
});

test("COT percentile reads against the last year of reports, as the note says", () => {
  // Two years of weekly reports: an old wide range, a tight high range over the last year.
  const points = Array.from({ length: 104 }, (_, i) => ({ day: addDays("2026-11-24", (i - 103) * 7), value: i < 52 ? 20000 + i * 7000 : 170000 + (i % 4) * 1000 }));
  points[103] = { day: "2026-11-24", value: 150000 };
  points[102] = { day: "2026-11-17", value: 152000 };
  const view = interpretCot(points);
  assert.equal(view.latest, 150000);
  assert.equal(view.delta, -2000);
  assert.match(view.note, /分位的低位/, `${view.note} reads the old range too`);
});

test("a big day is judged against the tape's own recent moves, and never called under 1%", () => {
  assert.equal(bigMoveThreshold([100, 100, 100]), 1);
  // Thirty days between 100 and 103: nine moves in ten are 3% or less, so 2% is no longer a big day.
  const tape = bars(31, (i) => ({ close: i % 2 ? 103 : 100, high: (i % 2 ? 103 : 100) + 1, low: (i % 2 ? 103 : 100) - 1 }));
  assert.ok(Math.abs(bigMoveThreshold(tape.map((b) => b.close)) - 3) < 1e-9);
  const dayMoves = (price: number) => runRules({ symbol: "XAUUSD", quote: quote(price, 100), bars: tape, levels: LEVELS, roundStep: null })
    .filter((a) => a.rule === "big_move" && a.variant === "day_change");
  assert.equal(dayMoves(102).length, 0);
  assert.equal(dayMoves(103.1).length, 1);
});

test("a cluster is named by its line; the round number beside it is noted, not reported", () => {
  const [only] = clusterLevels([
    { price: 3750, kind: "整数关口", weight: 4 }, { price: 3780.47, kind: "20日均线", weight: 2 }, { price: 3800, kind: "整数关口", weight: 0 },
  ], 41);
  assert.equal(only!.kind, "20日均线");
  assert.equal(only!.price, 3780.47);
  assert.equal(only!.near, 3750);
  assert.equal(only!.weight, 6);
  // A round number on its own keeps naming itself.
  const [lonely] = clusterLevels([{ price: 3650, kind: "整数关口", weight: 3 }], 41);
  assert.equal(lonely!.kind, "整数关口");
  assert.equal(lonely!.near, undefined);
});

test("the review walks the breakout rules over daily closes: a flat tape gives no signal, a runaway tape stands every day", () => {
  const quiet = reviewBreakouts(bars(80, () => ({ close: 100, high: 101, low: 99 })), null);
  assert.equal(quiet.days, 17);
  assert.ok(quiet.stats.every((s) => s.signals === 0 && s.rate === null));
  const runaway = reviewBreakouts(bars(80, (i) => ({ close: 100 + i * 3, high: 102 + i * 3, low: 98 + i * 3 })), null);
  const up = runaway.stats.find((s) => s.rule === "breakout")!;
  assert.equal(up.signals, 17);
  assert.equal(up.failed, 0);
  assert.equal(up.rate, 1);
  assert.equal(up.base, 1);
  assert.equal(runaway.from, beijingDate(day(60).toISOString()));
});
