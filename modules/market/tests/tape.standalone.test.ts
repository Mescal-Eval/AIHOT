// The tape reading on synthetic bars and quotes with known shapes: the norms come from the tape's
// own 5-minute history (an hour's scale, the recent tape's biggest half-hour moves, futures volume),
// the last half hour is measured between two quotes of the minute record and weighed against them,
// a jump is called on size, on the hour's norm or on the norm with volume — never on the norm alone
// — and one jump is one event until its window is past.
import assert from "node:assert/strict";
import { test } from "node:test";
import { beijingTime } from "@aihot/contracts/time";
import { crossedLevels, frameBaseline, frameReading, JUMP_HOLD_MINUTES, jumpAdvisory, nextTape, tapeBaseline, TAPE_BASELINE_DAYS, tapeReading, type TapeBar, type TapeBaseline, type TapeReading, type Tick } from "../backend/tape.ts";
import type { Bar } from "../backend/candles.ts";

const MINUTE = 60_000;
const BAR = 5 * MINUTE;
const at = (clock: string) => new Date(`2026-12-01T${clock}:00+08:00`);

/** `count` five-minute bars ending with the one that opens at `last`; close `3800 + i` so a bar's close names it. */
const ladder = (last: Date, count: number, volume: number | null = 100): TapeBar[] =>
  Array.from({ length: count }, (_, i) => ({ ts: new Date(last.getTime() - (count - 1 - i) * BAR), close: 3800 + i, volume }));

/** The minute record at the same moments, so a price names its moment: `3800 + i` at bar `i` of the ladder. */
const quotes = (last: Date, count: number): Tick[] => ladder(last, count).map((b, i) => ({ ts: b.ts, price: 3800 + i }));

/** The norms of a tape where the hour around 21:00 Beijing moves 0.2% in half an hour. */
const NORMS: TapeBaseline = {
  hourScale: new Map([[21, 0.2]]),
  pooledScale: 0.25,
  p95: 0.4,
  p99: 0.8,
  hourVolume: new Map([[21, 600]]),
  pooledVolume: 500,
};

/** A quote `percent` above the price the half hour is measured from. */
const px = (percent: number) => 3817 * (1 + percent / 100);

const read = (price: number, override: Partial<Parameters<typeof tapeReading>[0]> = {}): TapeReading | null =>
  tapeReading({ ticks: quotes(at("21:30"), 24), volumeBars: ladder(at("21:30"), 24), price, at: at("21:33"), baseline: NORMS, ...override });

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);

/** `days` of unbroken 5-minute bars from 08:00 Beijing: a random walk whose step is largest in the US morning and smallest before dawn. */
function walk(days: number): TapeBar[] {
  let seed = 7;
  const step = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
  let close = 3800;
  const out: TapeBar[] = [];
  for (let i = 0; i < days * 288; i++) {
    const ts = new Date(Date.UTC(2026, 11, 1, 0, i * 5));
    const hour = Number(beijingTime(ts).slice(0, 2));
    const size = hour >= 21 || hour <= 1 ? 0.0012 : hour >= 3 && hour <= 5 ? 0.0002 : 0.0005;
    close *= 1 + step() * size;
    // Futures volume: busy in the US morning, one lot otherwise.
    out.push({ ts, close, volume: hour >= 21 || hour <= 1 ? 400 : 100 });
  }
  return out;
}

test("the reading runs from the last quote before half an hour and one hour ago to the price now", () => {
  // 24 quotes from 19:35 to 21:30: the 21:00 quote (3817) is the last before 21:03, the 20:30 one (3811) the last before 20:33.
  const reading = read(px(1))!;
  near(reading.move30, 1);
  near(reading.move60!, (3817 * 1.01 / 3811 - 1) * 100);
  near(reading.z30, 5);
  // The six complete futures bars traded 600 lots against an hour's norm of 600.
  near(reading.rvol!, 1);
  // A bar still forming carries a partial count and stays out: the same tape with a 5000-lot forming bar reads the same.
  const busyForming = ladder(at("21:30"), 24).map((b, i, all) => (i === all.length - 1 ? { ...b, volume: 5000 } : b));
  near(read(3816, { volumeBars: busyForming })!.rvol!, 1);
  // Without futures volume there is no volume reading, and the rest is unaffected.
  assert.equal(read(px(1), { volumeBars: [] })!.rvol, null);
  // An hour with no norm of its own is read against the whole tape's.
  const quiet = tapeReading({ ticks: quotes(at("15:30"), 24), volumeBars: [], price: 3820, at: at("15:33"), baseline: NORMS })!;
  near(quiet.z30, ((3820 / 3817 - 1) * 100) / 0.25);
});

test("the move needs a quote from half an hour back; gaps after it cost nothing", () => {
  const ticks = quotes(at("21:30"), 24);
  const without = (record: Tick[], ...clocks: string[]) => record.filter((t) => !clocks.some((c) => at(c).getTime() === t.ts.getTime()));
  // No quote near the moment half an hour back — the record stops an hour ago, or 21:00 is missing
  // and 20:55 is too early to stand for 21:03 — and the window would silently stretch: nothing is read.
  assert.equal(read(px(1), { ticks: ticks.slice(0, 12) }), null);
  assert.equal(read(px(1), { ticks: without(ticks, "21:00") }), null);
  // Quotes missing inside the half hour and inside the hour cost nothing: a move is two prices.
  const gappy = read(px(1), { ticks: without(ticks, "21:05", "20:40") })!;
  near(gappy.move30, 1);
  near(gappy.move60!, (3817 * 1.01 / 3811 - 1) * 100);
  // A quote up to three minutes late for its moment still stands for it (21:00 for 21:03); four is too late (20:59).
  const everyMinute = Array.from({ length: 74 }, (_, i) => ({ ts: new Date(at("21:33").getTime() - (73 - i) * MINUTE), price: 3800 + i }));
  const measured = (record: Tick[]) => tapeReading({ ticks: record, volumeBars: [], price: 3840 * 1.01, at: at("21:33"), baseline: NORMS });
  near(measured(everyMinute.filter((t) => t.ts.getTime() <= at("21:00").getTime()))!.move30, 1);
  assert.equal(measured(everyMinute.filter((t) => t.ts.getTime() < at("21:00").getTime())), null);
  const bars = ladder(at("21:30"), 24);
  // Futures bars that stopped a quarter of an hour ago give no volume reading, and cost nothing else.
  const lagging = read(px(1), { volumeBars: bars.slice(0, 21) })!;
  assert.equal(lagging.rvol, null);
  near(lagging.move30, 1);
});

test("a jump is called on size, on the hour's norm, or on the norm with volume — never on the norm alone", () => {
  assert.equal(read(px(0.105))!.state, "calm", "+0.1% is an ordinary half hour");
  assert.equal(read(px(0.5))!.state, "active", "+0.5% sits in the recent tape's top twentieth, short of a jump");
  // 3.6 spreads of the hour's norm without volume is still only "active"…
  assert.equal(read(px(0.726))!.jump, false);
  // …and the same move with futures trading 2.5× its norm is a jump.
  const busy = ladder(at("21:30"), 24, 250);
  assert.equal(read(px(0.726), { volumeBars: busy })!.jump, true);
  // Five spreads of the hour's norm is a jump without any volume at all…
  assert.equal(read(px(1), { volumeBars: [] })!.jump, true);
  // …and so is the top percentile of the tape's half-hour moves at an hour that usually moves five times as much.
  const loudHour = { ...NORMS, hourScale: new Map([[21, 1]]) };
  const sized = read(px(1), { baseline: loudHour })!;
  assert.equal(sized.jump, true);
  near(sized.z30, 1);
  // The norm before dawn is tiny: 0.16% is eight spreads of it, and under the floor.
  const dead = { ...NORMS, hourScale: new Map([[21, 0.02]]) };
  const dawn = read(px(0.16), { baseline: dead })!;
  assert.ok(dawn.z30 > 7 && dawn.jump === false && dawn.state === "calm", `z ${dawn.z30}`);
  // The floor holds for size too: on a tape whose top percentile is 0.1%, 0.2% is only "active".
  const tiny = read(px(0.2), { baseline: { ...NORMS, p95: 0.05, p99: 0.1 } })!;
  assert.equal(tiny.state, "active");
  assert.equal(tiny.jump, false);
  // Volume confirms a move that is already far from the hour's norm, not one that is merely large:
  // 2.75 spreads with 2.5× volume is no jump.
  const barely = read(px(0.55), { volumeBars: busy })!;
  assert.ok(Math.abs(barely.z30 - 2.75) < 1e-6 && barely.rvol! === 2.5, `${barely.z30} spreads, ${barely.rvol}× volume`);
  assert.equal(barely.jump, false);
});

test("the norms come from the tape's own history, an hour at a time, and never from the half hour being judged", () => {
  // Six days from 08:00: five full days of every Beijing hour, enough for an hour's own norm.
  const bars = walk(6);
  const end = new Date(bars.at(-1)!.ts.getTime() + BAR);
  const baseline = tapeBaseline(bars, bars, end)!;
  // The US morning moves several times what the hours before dawn move.
  assert.ok(baseline.hourScale.get(23)! > 3 * baseline.hourScale.get(4)!, `${baseline.hourScale.get(23)} vs ${baseline.hourScale.get(4)}`);
  for (const scale of baseline.hourScale.values()) assert.ok(scale > 0);
  assert.ok(baseline.p99 > baseline.p95 && baseline.p95 > 0);
  // The half hour being judged never shapes the norms: a spike in it is left out. A short tape, so
  // that six spiked windows are more than its top percentile.
  const short = walk(1.25);
  const endOfShort = new Date(short.at(-1)!.ts.getTime() + BAR);
  const spiked = [...short.slice(0, -6), ...short.slice(-6).map((b, i) => ({ ...b, close: b.close * (1 + 0.01 * (i + 1)) }))];
  const beforeTheSpike = new Date(endOfShort.getTime() - 30 * MINUTE);
  assert.ok(tapeBaseline(spiked, spiked, beforeTheSpike)!.p99 < 1, "the last half hour is left out of the norms");
  assert.ok(tapeBaseline(spiked, spiked, endOfShort)!.p99 > 1, "and it is the spike that is left out");
  // An hour with less than a week of its own windows has no norm and reads off the whole tape.
  const thin = bars.filter((b) => !(beijingTime(b.ts).slice(0, 5) >= "09:00" && beijingTime(b.ts).slice(0, 5) < "10:00" && b.ts.getTime() >= bars[288]!.ts.getTime()));
  assert.ok(baseline.hourVolume.has(9) && !tapeBaseline(thin, thin, end)!.hourScale.has(9));
  // Futures volume is the median half hour of the same Beijing hour: 6 × 400 lots in the US morning.
  assert.equal(baseline.hourVolume.get(22), 2400);
  assert.equal(baseline.hourVolume.get(10), 600);
  assert.equal(baseline.pooledVolume, 600);
  // One torrent of volume (bar 600 closes at 10:05 on the third day) does not raise its hour's norm either.
  const torrent = bars.map((b, i) => (i >= 595 && i <= 600 ? { ...b, volume: b.volume! * 20 } : b));
  assert.equal(tapeBaseline(torrent, torrent, end)!.hourVolume.get(10), 600);
  // Less than a day of bars says nothing yet.
  assert.equal(tapeBaseline(walk(0.5), walk(0.5), end), null);
  assert.equal(tapeBaseline([], [], end), null);
});

test("one break in an hour's history does not widen that hour's norm", () => {
  // Six days in which every half-hour move is ±0.2%, but for one of +6% just after nine.
  const step: number[] = Array.from({ length: 6 * 288 }, (_, i) => (i % 2 ? 0.002 : -0.002));
  step[300] = 0.06;
  const closes: number[] = [];
  for (let i = 0; i < step.length; i++) closes.push(i < 6 ? 3800 : closes[i - 6]! * (1 + step[i]!));
  const bars = closes.map((close, i) => ({ ts: new Date(Date.UTC(2026, 11, 1, 0, i * 5)), close, volume: 100 }));
  const end = new Date(bars.at(-1)!.ts.getTime() + BAR);
  const baseline = tapeBaseline(bars, [], end)!;
  const brokenHour = Number(beijingTime(new Date(bars[300]!.ts.getTime() + BAR)).slice(0, 2));
  const quietHour = (brokenHour + 3) % 24;
  // A standard deviation of that hour would read 0.78, four times any other hour's.
  assert.ok(baseline.hourScale.get(brokenHour)! < 0.35, `${baseline.hourScale.get(brokenHour)}`);
  assert.ok(Math.abs(baseline.hourScale.get(brokenHour)! - baseline.hourScale.get(quietHour)!) < 0.02);
});

test("one jump is one event while its half-hour window holds it; the reversal is another", () => {
  const now = at("21:40");
  const up: TapeReading = { move30: 0.9, move60: 1.1, z30: 4.5, rvol: null, size: false, jump: true, state: "jump" };
  const down: TapeReading = { ...up, move30: -1.2, move60: -0.3, z30: -6 };
  const calm: TapeReading = { move30: 0.1, move60: 0.2, z30: 0.5, rvol: 1, size: false, jump: false, state: "calm" };
  const first = nextTape(null, up, now);
  assert.deepEqual(first, { state: "jump", jump: { at: now, direction: "up" }, started: true });
  // The same move, read a minute later, is not news again.
  const minute = new Date(now.getTime() + MINUTE);
  const again = nextTape(first.jump, { ...up, move30: 0.95 }, minute);
  assert.equal(again.started, false);
  assert.deepEqual(again.jump, first.jump);
  // Once the move has faded the tape is still on that jump until the window is past.
  const faded = nextTape(again.jump, calm, new Date(now.getTime() + 10 * MINUTE));
  assert.deepEqual(faded, { state: "jump", jump: first.jump, started: false });
  // The window past, the same tape is calm and carries no jump.
  const later = nextTape(faded.jump, calm, new Date(now.getTime() + (JUMP_HOLD_MINUTES + 1) * MINUTE));
  assert.deepEqual(later, { state: "calm", jump: null, started: false });
  // A jump the other way inside the window is a second event.
  const reversal = nextTape(again.jump, down, new Date(now.getTime() + 12 * MINUTE));
  assert.deepEqual(reversal, { state: "jump", jump: { at: new Date(now.getTime() + 12 * MINUTE), direction: "down" }, started: true });
  // A jump-sized move in the same direction after the window is past is news again too.
  const next = nextTape(first.jump, up, new Date(now.getTime() + (JUMP_HOLD_MINUTES + 1) * MINUTE));
  assert.equal(next.started, true);
});

test("the advisory says what the tape did and where it stands, in the site's words", () => {
  const reading: TapeReading = { move30: 1.0, move60: 1.16, z30: 5, rvol: 3.1, size: true, jump: true, state: "jump" };
  const up = jumpAdvisory({
    symbolName: "伦敦金现", price: 3838, reading, hour: 21,
    crossed: [{ price: 3820.32, kind: "阻力R1" }, { price: 3800, kind: "整数关口" }],
    event: { day: "2026-12-04", label: "非农就业", exact: false, beijing: { day: "2026-12-04", time: "21:30" } },
  });
  assert.equal(up.rule, "jump");
  assert.equal(up.direction, "up");
  assert.equal(up.strength, 3);
  assert.equal(up.key, null, "a jump is an event in time: it is told once, by its own start");
  assert.equal(up.level, null);
  assert.equal(up.price, 3838);
  assert.equal(up.title, "伦敦金现半小时急涨 1.00%");
  for (const expected of [
    "伦敦金现报 3838.00", "近 30 分钟上涨 1.00%", "近 1 小时 +1.16%，其中更早半小时 +0.16%",
    `约为北京 21 点前后常态的 5.0 倍`, `幅度进入近 ${TAPE_BASELINE_DAYS} 天半小时涨跌的前 1%`,
    "COMEX 期金同期成交约为常态的 3.1 倍", "盘中站上阻力R1 3820.32、整数关口 3800.00", "非农就业（21:30）发布后的数据窗口",
  ]) {
    assert.ok(up.body.includes(expected), `${expected} — ${up.body}`);
  }
  // A fall with nothing else to say: smaller than the tape's top percentile, ordinary volume (said, not
  // called heavy), no line crossed, no data due. The half hour before it rose, which the two figures give.
  const down = jumpAdvisory({
    symbolName: "伦敦金现", price: 3760, reading: { move30: -1.05, move60: -0.8, z30: -4.2, rvol: 1.2, size: false, jump: true, state: "jump" }, hour: 3, crossed: [], event: null,
  });
  assert.equal(down.title, "伦敦金现半小时急跌 1.05%");
  assert.equal(down.direction, "down");
  assert.ok(down.body.includes("近 30 分钟下跌 1.05%") && down.body.includes("近 1 小时 -0.80%，其中更早半小时 +0.25%"));
  assert.ok(down.body.includes("约为北京 3 点前后常态的 4.2 倍"));
  assert.ok(down.body.includes("COMEX 期金同期成交约为常态的 1.2 倍"));
  for (const absent of ["前 1%", "盘中", "数据窗口"]) assert.ok(!down.body.includes(absent), `${absent} — ${down.body}`);
  // Without futures volume the signal says so, and without an hour of quotes there is no earlier half hour to print.
  const blind = jumpAdvisory({
    symbolName: "伦敦金现", price: 3770, reading: { move30: 0.6, move60: null, z30: 4.1, rvol: null, size: false, jump: true, state: "jump" }, hour: 6, crossed: [], event: null,
  });
  assert.ok(blind.body.includes("COMEX 期金同期成交数据暂缺") && !blind.body.includes("近 1 小时"), blind.body);
  // An hour's move too small to print carries no minus sign: never "-0.00%".
  const flat = jumpAdvisory({
    symbolName: "伦敦金现", price: 3770, reading: { move30: 0.6, move60: -0.001, z30: 4.3, rvol: 2.4, size: false, jump: true, state: "jump" }, hour: 6, crossed: [], event: null,
  });
  assert.ok(flat.body.includes("近 1 小时 0.00%，其中更早半小时 -0.60%") && !flat.body.includes("-0.00%"), flat.body);
  // Advice wording rules, as for every signal.
  assert.doesNotMatch(`${up.title}${up.body}${down.title}${down.body}`, /买入|卖出|目标价|止损|止盈|加仓|减仓|抄底|满仓|清仓/);
});

test("crossed levels: the lines a move passed through, the end of the move first, at most three", () => {
  const levels = {
    resistance: [{ price: 3900, kind: "整数关口" }, { price: 3820.32, kind: "阻力R1" }],
    support: [{ price: 3800, kind: "整数关口" }, { price: 3750, kind: "支撑S1" }, { price: 3600, kind: "支撑S2" }],
  };
  assert.deepEqual(crossedLevels(levels, 3838, 3800), [{ price: 3820.32, kind: "阻力R1" }]);
  assert.deepEqual(crossedLevels(levels, 3800, 3838), [{ price: 3820.32, kind: "阻力R1" }], "the level the move starts from is not crossed");
  assert.deepEqual(crossedLevels(levels, 3780, 3835), [{ price: 3820.32, kind: "阻力R1" }, { price: 3800, kind: "整数关口" }]);
  assert.deepEqual(crossedLevels(levels, 3760, 3590), [{ price: 3600, kind: "支撑S2" }, { price: 3750, kind: "支撑S1" }]);
  assert.deepEqual(crossedLevels(levels, 3700, 3760), [{ price: 3750, kind: "支撑S1" }]);
  // A long way in one move names the three nearest, not all of them.
  const many = { resistance: [], support: [3700, 3650, 3600, 3550].map((p) => ({ price: p, kind: "整数关口" })) };
  assert.deepEqual(crossedLevels(many, 3800, 3500).map((l) => l.price), [3550, 3600, 3650]);
  assert.deepEqual(crossedLevels({ resistance: [], support: [] }, 3700, 3800), []);
});

// ── The longer time frames ───────────────────────────────────────────────────────────────────

/** `closes`, one hourly bar each, stamped where each closed from 08:00 Beijing; a bar's open, high and low sit on its close. */
const hourly = (closes: number[], gapAfterBars = -1): Bar[] => closes.map((close, i) => ({
  ts: new Date(Date.UTC(2026, 11, 1, 0, 0) + (i * 60 + (gapAfterBars >= 0 && i > gapAfterBars ? 48 * 60 : 0)) * MINUTE),
  open: close, high: close, low: close, close, volume: 100,
}));

/** `count` closes on a deterministic random walk around `level`: no trend and no period, so every six-bar return differs. */
const roamCloses = (level: number, count: number, seed = 7): number[] => {
  let state = seed;
  const step = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
  const out: number[] = [];
  let close = level;
  for (let i = 0; i < count; i++) {
    close *= 1 + step() * 0.003;
    out.push(close);
  }
  return out;
};
const roam = (level: number, count: number): Bar[] => hourly(roamCloses(level, count));
const after = (bars: Bar[]) => new Date(bars.at(-1)!.ts.getTime() + MINUTE);

test("a longer frame's norms are six-bar returns read inside each series, never across the seam of two", () => {
  // Two series at different prices. Read as one, the six windows over the seam move about 100% and
  // reach the top percentile; read apart, the top percentile stays under two percent.
  const low = roam(100, 300);
  const high = roam(200, 300);
  assert.ok(frameBaseline([[...low, ...high]], [], after(high))!.p99 > 5);
  assert.ok(frameBaseline([low, high], [], after(high))!.p99 < 2);
});

test("a window is six bars apart, not six hours: the windows over a two-day gap count, and only those closed by `before` do", () => {
  // A weekend in the middle of one series: only the six windows straddling it move about ten
  // percent, enough to be the top percentile and no more.
  const gapped = hourly([...roamCloses(100, 300), ...roamCloses(110, 100)], 299);
  const norms = frameBaseline([gapped], [], after(gapped))!;
  assert.ok(norms.p99 > 5);
  assert.ok(norms.p95 < 2);
  // Forty rising bars at the end: with every window counted they are more than the top twentieth…
  const run = hourly([...roamCloses(100, 300), ...Array.from({ length: 40 }, (_, i) => 100 * 1.01 ** (i + 1))]);
  assert.ok(frameBaseline([run], [], after(run))!.p95 > 5);
  // …and with `before` set where the run begins, the windows that closed after it are left out.
  assert.ok(frameBaseline([run], [], run[300]!.ts)!.p95 < 2);
});

test("a longer frame says nothing without a day's worth of windows, or without moves", () => {
  assert.equal(frameBaseline([roam(100, 293)], [], after(roam(100, 293))), null);
  assert.ok(frameBaseline([roam(100, 294)], [], after(roam(100, 294))), "294 bars close 288 windows, a day's worth");
  const still = hourly(new Array<number>(300).fill(100));
  assert.equal(frameBaseline([still], [], after(still)), null, "a frame that never moves has no spread");
});

test("a longer frame is read from the price now against the close six closed bars back, and judged the way the half hour is", () => {
  const bars = hourly(Array.from({ length: 30 }, (_, i) => 3800 + i * 7));
  const at = new Date(bars.at(-1)!.ts.getTime() + 10 * MINUTE);
  const base = bars.at(-6)!.close;
  const read = (price: number, moment = at, volumeBars: Bar[] = bars) =>
    frameReading({ price, at: moment, baseline: NORMS, bars, volumeBars, frame: "60m" });
  const reading = read(base * 1.02)!;
  near(reading.move, 2);
  assert.equal(reading.state, "jump", "two percent is past the recent frame's top percentile");
  // Futures volume of the last six closed bars against the pooled median: the hour has no norm of its own.
  near(reading.rvol!, 600 / 500);
  // The newest of those bars must be recent for the frame: three hours is too old for an hourly one.
  assert.equal(read(base, new Date(at.getTime() + 3 * 60 * MINUTE))!.rvol, null);
  assert.equal(read(base, at, [])!.rvol, null);
  // An ordinary move is calm; no six closed bars, nothing to read.
  assert.equal(read(base * 1.0001)!.state, "calm");
  assert.equal(frameReading({ price: base, at, baseline: NORMS, bars: bars.slice(0, 5), volumeBars: bars, frame: "60m" }), null);
});

test("on a longer frame one jump is held for its own window, six bars long", () => {
  const now = at("21:00");
  const jump = { move30: 1, jump: true, state: "jump" } as const;
  const calm = { move30: 0.05, jump: false, state: "calm" } as const;
  const sixHours = 6 * 60 * MINUTE;
  const first = nextTape(null, jump, now, sixHours);
  assert.equal(first.started, true);
  // Five hours on, the same direction is still inside its window; an hour later it is news again.
  assert.equal(nextTape(first.jump, calm, new Date(now.getTime() + 5 * 60 * MINUTE), sixHours).state, "jump");
  const again = nextTape(first.jump, jump, new Date(now.getTime() + 6 * 60 * MINUTE + MINUTE), sixHours);
  assert.equal(again.started, true);
  // The half hour's own hold is unchanged when no window is named.
  assert.equal(nextTape(first.jump, calm, new Date(now.getTime() + (JUMP_HOLD_MINUTES + 1) * MINUTE)).state, "calm");
});
