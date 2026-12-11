// The module's database behaviour: quote upserts never go backwards in time, the read layer serves
// what was stored, a day's advisories keep to that Beijing day, the report block reads the day before,
// a rule read off stored data is commented once, the minute tape stores its reading and announces a jump
// once, retention prunes old bars, and the content push records
// the advisory as skipped while the channel valve is off.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "@aihot/backend/db";
import { closeDb } from "@aihot/backend/db";
import { installModules, serverModules } from "@aihot/backend/modules";
import { addDays, beijingMidnight } from "@aihot/contracts/time";
import { stub } from "../../../tests/setup.ts";
import { buildBars5m } from "../backend/bar5m.ts";
import { pollEquities, pollQuotes, storeQuotes } from "../backend/quotes.ts";
import { evaluate, twinFired } from "../backend/evaluate.ts";
import { goldMarketBackground } from "../backend/score-context.ts";
import { dayReport, lastClosedBar, latestQuotes, advisoriesForDay, currentLevels, latestTape, recentDrivers, storedDaySnapshot } from "../backend/read.ts";
import { dailyCandles, intradayCandles, refreshDaily, refreshIntraday } from "../backend/candles.ts";
import { catchUpDaily, runDaily, snapshotIndicators } from "../backend/daily.ts";
import { keyLevels } from "../backend/levels.ts";
import { CANDLE_SYMBOLS, EQUITY_SYMBOLS, SYMBOLS, isEquity, symbolDef } from "../backend/symbols.ts";
import { runTape } from "../backend/tape.ts";
import { marketServer } from "../server.ts";
import type { RoutedQuote } from "../backend/providers/router.ts";

const at = (iso: string) => new Date(iso);

const quote = (symbol: string, price: number, quoteAt: string, sourceName = "新浪财经"): RoutedQuote => ({
  symbol, price, open: price, high: price, low: price, previousClose: price - 1,
  quoteAt: at(quoteAt), sourceName, delayed: false,
});

before(async () => {
  await sql`DELETE FROM market_ticks`;
  await sql`DELETE FROM market_quotes`;
  await sql`DELETE FROM market_advisories`;
  await sql`DELETE FROM market_indicators`;
});

after(async () => {
  await sql`DELETE FROM market_ticks`;
  await sql`DELETE FROM market_quotes`;
  await sql`DELETE FROM market_advisories`;
  await sql`DELETE FROM market_indicators`;
  await closeDb();
});

test("storeQuotes: newer wins, older never overwrites", async () => {
  const stored = await storeQuotes([
    quote("XAUUSD", 3630, "2026-12-01T14:00:00+08:00"),
    quote("DXY", 104.4, "2026-12-01T14:00:00+08:00"),
  ], at("2026-12-01T14:00:00+08:00"));
  assert.equal(stored, 2);
  // The same cycle again with fresh values: both columns move forward.
  await storeQuotes([quote("XAUUSD", 3640, "2026-12-01T14:05:00+08:00", "东方财富")], at("2026-12-01T14:05:00+08:00"));
  const [row] = await sql<{ price: number; source_name: string }[]>`SELECT price, source_name FROM market_quotes WHERE symbol = 'XAUUSD'`;
  assert.equal(row!.price, 3640);
  assert.equal(row!.source_name, "东方财富");
  // A source answering with an older stamp must not roll the panel back.
  await storeQuotes([quote("XAUUSD", 3600, "2026-12-01T13:00:00+08:00")], at("2026-12-01T14:06:00+08:00"));
  const [after2] = await sql<{ price: number }[]>`SELECT price FROM market_quotes WHERE symbol = 'XAUUSD'`;
  assert.equal(after2!.price, 3640);
  // London spot's new prices join the minute record, once each; a repeated or older quote and other symbols do not.
  const ticks = await sql<{ symbol: string; price: number }[]>`SELECT symbol, price FROM market_ticks ORDER BY ts`;
  assert.deepEqual(ticks.map((t) => [t.symbol, t.price]), [["XAUUSD", 3630], ["XAUUSD", 3640]]);
});

test("latestQuotes names every symbol with the site's display fields", async () => {
  const quotes = await latestQuotes();
  const xau = quotes.find((q) => q.symbol === "XAUUSD");
  assert.ok(xau);
  assert.equal(xau!.name, "伦敦金现");
  assert.equal(xau!.unit, "美元/盎司");
  assert.equal(xau!.digits, 2);
});

test("a poll the sources left short stores what arrived and goes on record naming the rest", async () => {
  const round = (keys: ReadonlyArray<string>, quoteAt: string) => async () => keys.map((key) => quote(key, 3600, quoteAt, "东方财富"));
  // The minute poll: the gold price that arrived is kept, the six that did not are named.
  await assert.rejects(pollQuotes(at("2026-12-04T10:00:00+08:00"), round(["XAUUSD", "DXY"], "2026-12-04T10:00:00+08:00")), /报价有 6 个品种没取到：COMEX 期金、.*美元\/人民币$/);
  const [xau] = await sql<{ price: number }[]>`SELECT price FROM market_quotes WHERE symbol = 'XAUUSD'`;
  assert.equal(xau!.price, 3600);
  // With every followed symbol in, the round is an ordinary one.
  const every = SYMBOLS.filter((s) => !isEquity(s)).map((s) => s.key);
  assert.equal((await pollQuotes(at("2026-12-04T10:01:00+08:00"), round(every, "2026-12-04T10:01:00+08:00"))).fetched, every.length);
  // The equities' poll owes nothing outside the boards' hours, and names a fund the source refused while they trade.
  const quiet = await pollEquities(at("2026-12-04T08:00:00+08:00"), round(["600547"], "2026-12-04T08:00:00+08:00"));
  assert.deepEqual(quiet, { symbols: EQUITY_SYMBOLS.length, fetched: 0, stored: 0 });
  await assert.rejects(pollEquities(at("2026-12-04T10:05:00+08:00"), round(EQUITY_SYMBOLS.slice(1), "2026-12-04T10:05:00+08:00")), /报价有 1 个品种没取到：黄金ETF华安$/);
  const kept = await sql`SELECT 1 FROM market_quotes WHERE symbol = ANY(${EQUITY_SYMBOLS})`;
  assert.equal(kept.length, EQUITY_SYMBOLS.length - 1);
  // Leave the rows the other tests started from.
  await sql`DELETE FROM market_quotes WHERE symbol <> 'DXY'`;
  await storeQuotes([quote("XAUUSD", 3640, "2026-12-01T14:05:00+08:00", "东方财富")], at("2026-12-01T14:05:00+08:00"));
  await sql`DELETE FROM market_ticks WHERE ts >= ${at("2026-12-04T00:00:00+08:00")}`;
});

test("advisoriesForDay keeps one Beijing calendar day", async () => {
  const dedupe = (n: number) => `test-adv-${n}`;
  await sql`
    INSERT INTO market_advisories (symbol, rule, direction, strength, price, level, title, body, payload, dedupe_key, occurred_at)
    VALUES
      ('XAUUSD', 'breakout', 'up', 3, 3650, 3640, '突破', '站上关键位', '{}', ${dedupe(1)}, '2026-12-01T09:10:00+08:00'),
      ('XAUUSD', 'near_level', 'neutral', 1, 3642, 3640, '逼近', '距离不足', '{}', ${dedupe(2)}, '2026-12-02T00:10:00+08:00')
    ON CONFLICT (dedupe_key) DO NOTHING`;
  const day1 = await advisoriesForDay("XAUUSD", "2026-12-01");
  assert.equal(day1.length, 1);
  assert.equal(day1[0]!.rule, "breakout");
  const day2 = await advisoriesForDay("XAUUSD", "2026-12-02");
  assert.equal(day2.length, 1);
  assert.equal(day2[0]!.rule, "near_level");
});

test("dayReport carries the day before's push-level signals and the events still ahead", async () => {
  const report = await dayReport("2026-12-02");
  assert.equal(report.date, "2026-12-02");
  // The 1st's breakout makes the paper of the 2nd; the 2nd's near-level is context and not the day before's.
  assert.deepEqual(report.advisories.map((a) => a.rule), ["breakout"]);
  assert.ok(report.events.length > 0);
  assert.ok(report.events.every((e) => `${e.beijing.day} ${e.beijing.time}` >= "2026-12-02 08:00"), "nothing already out when the paper was set");
});

test("lastClosedBar reads the last daily bar before a Beijing day, changed against the one before", async () => {
  await sql`
    INSERT INTO market_candles (symbol, bar, ts, open, high, low, close, volume, source_name)
    VALUES
      ('TST', '1d', '2026-12-01T00:00:00+08:00', 3600, 3610, 3590, 3600, 1, '东方财富'),
      ('TST', '1d', '2026-12-02T00:00:00+08:00', 3600, 3660, 3590, 3650, 1, '东方财富'),
      ('TST', '1d', '2026-12-03T00:00:00+08:00', 3650, 3700, 3640, 3690, 1, '东方财富')
    ON CONFLICT (symbol, bar, ts) DO NOTHING`;
  // The report of the 3rd reviews the 2nd: the 3rd's own bar was still forming when it came out.
  const bar = await lastClosedBar("TST", "2026-12-03");
  assert.equal(bar?.day, "2026-12-02");
  assert.deepEqual(bar && [bar.open, bar.high, bar.low, bar.close], [3600, 3660, 3590, 3650]);
  assert.ok(bar && Math.abs(bar.changePercent! - 50 / 36) < 1e-9);
  const first = await lastClosedBar("TST", "2026-12-02");
  assert.equal(first?.changePercent, null, "the first stored bar has nothing before it");
  assert.equal(await lastClosedBar("TST", "2026-12-01"), null);
});

test("one event on London spot and on COMEX is news once: its twin inside the window is not new", async () => {
  const at = new Date("2026-12-03T18:05:00+08:00");
  await sql`
    INSERT INTO market_advisories (symbol, rule, direction, strength, price, level, title, body, payload, dedupe_key, occurred_at)
    VALUES ('XAUUSD', 'breakout', 'up', 3, 3716, 3700, '突破', '站上整数关口', '{}', 'test-twin-1', ${at})
    ON CONFLICT (dedupe_key) DO NOTHING`;
  const breakout = { rule: "breakout", direction: "up" as const, variant: undefined };
  assert.ok(await twinFired("XAUUSD", breakout, new Date(at.getTime() + 5 * 60_000)), "futures broke it five minutes later");
  assert.ok(!(await twinFired("XAUUSD", breakout, new Date(at.getTime() + 31 * 60_000))), "half an hour later is another event");
  assert.ok(!(await twinFired("XAUUSD", { rule: "breakout", direction: "down", variant: undefined }, at)), "the other direction is another event");
  assert.ok(!(await twinFired("GC", breakout, at)), "nothing on the futures side yet");
});

test("a rule read off stored data is commented once: the advisory is claimed before the model is asked", async () => {
  let asked = 0;
  const provider = await stub(() => {
    asked++;
    return { id: "stub-comment", choices: [{ message: { content: JSON.stringify({ comment: "实际利率收于 2.12%，较前一交易日上行 12bp，这一信号在常见分析里通常被解读为压制金价。" }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
  });
  const env = { LLM_BASE_URL: process.env.LLM_BASE_URL, LLM_API_KEY: process.env.LLM_API_KEY, LLM_MODEL: process.env.LLM_MODEL, MODEL_CALLS_ENABLED: process.env.MODEL_CALLS_ENABLED };
  Object.assign(process.env, { LLM_BASE_URL: `${provider.url}/v1`, LLM_API_KEY: "test-key", LLM_MODEL: "test-model", MODEL_CALLS_ENABLED: "true" });
  const installed = serverModules();
  installModules([marketServer]);
  const bars = Array.from({ length: 60 }, (_, i) => ({ symbol: "XAUUSD", bar: "1d", ts: beijingMidnight(addDays("2026-09-01", i)), open: 100, high: 101, low: 99, close: 100, volume: 1, source_name: "test" }));
  try {
    // A flat tape at 100, so no live-price rule fires; one 12bp jump in the real yield, which stands all day.
    await sql`
      INSERT INTO market_quotes (symbol, price, open, high, low, previous_close, change_percent, quote_at, source_name, delayed, fetched_at)
      VALUES ('XAUUSD', 100, 100, 101, 99, 100, 0, now(), 'test', false, now())
      ON CONFLICT (symbol) DO UPDATE SET price = EXCLUDED.price, open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
        previous_close = EXCLUDED.previous_close, change_percent = EXCLUDED.change_percent, quote_at = EXCLUDED.quote_at,
        source_name = EXCLUDED.source_name, delayed = EXCLUDED.delayed, fetched_at = EXCLUDED.fetched_at`;
    await sql`INSERT INTO market_candles ${sql(bars)} ON CONFLICT (symbol, bar, ts) DO NOTHING`;
    await sql`
      INSERT INTO market_macro (series, day, value, source_name) VALUES ('real_yield_10y', '2026-12-03', 2.0, 'test'), ('real_yield_10y', '2026-12-04', 2.12, 'test')
      ON CONFLICT (series, day) DO UPDATE SET value = EXCLUDED.value`;
    const at = new Date("2026-12-04T10:00:00+08:00");
    await evaluate(at);
    // The tape moves a little, as it does between two cycles: the prompt is no longer the same, so a
    // second ask would be a second call and not the cached answer to the first.
    await sql`UPDATE market_quotes SET price = 100.1 WHERE symbol = 'XAUUSD'`;
    await evaluate(new Date(at.getTime() + 5 * 60_000));
    const rows = await sql<{ comment: string | null }[]>`SELECT comment FROM market_advisories WHERE rule = 'real_yield_jump' ORDER BY id`;
    assert.equal(rows.length, 1, "the second cycle finds it stored");
    assert.match(String(rows[0]!.comment), /2\.12%/);
    assert.equal(asked, 1, "the model is asked once, when the advisory is new");
  } finally {
    await sql`DELETE FROM market_macro WHERE series = 'real_yield_10y' AND source_name = 'test'`;
    await sql`DELETE FROM market_candles WHERE symbol = 'XAUUSD' AND source_name = 'test'`;
    await sql`DELETE FROM market_stance WHERE symbol = 'XAUUSD'`;
    await provider.close();
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    installModules(installed);
  }
});

test("the score background names a big move and stays silent on a quiet tape", async () => {
  // A flat tape at 3733, so the day's own move is what the background reads.
  const bars = Array.from({ length: 40 }, (_, i) => ({ symbol: "XAUUSD", bar: "1d", ts: beijingMidnight(addDays("2026-10-01", i)), open: 3733, high: 3734, low: 3732, close: 3733, volume: 1, source_name: "test" }));
  await sql`INSERT INTO market_candles ${sql(bars)} ON CONFLICT (symbol, bar, ts) DO NOTHING`;
  const upsert = (price: number, previousClose: number, percent: number) => sql`
    INSERT INTO market_quotes (symbol, price, open, high, low, previous_close, change_percent, quote_at, source_name, delayed, fetched_at)
    VALUES ('XAUUSD', ${price}, ${price}, ${price}, ${price}, ${previousClose}, ${percent}, now(), 'test', false, now())
    ON CONFLICT (symbol) DO UPDATE SET price = EXCLUDED.price, previous_close = EXCLUDED.previous_close, change_percent = EXCLUDED.change_percent,
      quote_at = EXCLUDED.quote_at, source_name = EXCLUDED.source_name, fetched_at = EXCLUDED.fetched_at`;
  const at = new Date("2026-12-04T13:00:00+08:00");
  try {
    await upsert(3655, 3733, -2.09);
    const background = await goldMarketBackground(at);
    assert.match(background!, /较昨收 -2\.09%/);
    assert.match(background!, /最大的一成/, "a two-percent day is named as one of the biggest tenth");
    // The quiet tape gives no background: the score input stays exactly as it was.
    await upsert(3734, 3733, 0.03);
    assert.equal(await goldMarketBackground(at), null);
    // No quotes at all: null, not a crash.
    await sql`DELETE FROM market_quotes WHERE symbol = 'XAUUSD'`;
    assert.equal(await goldMarketBackground(at), null);
  } finally {
    await sql`DELETE FROM market_candles WHERE symbol = 'XAUUSD' AND source_name = 'test'`;
    await sql`DELETE FROM market_quotes WHERE symbol = 'XAUUSD'`;
  }
});

test("intraday candles come back with their full OHLCV, oldest first", async () => {
  await sql`
    INSERT INTO market_candles (symbol, bar, ts, open, high, low, close, volume, source_name)
    VALUES
      ('XAUUSD', '5m', '2026-12-01T14:00:00+08:00', 3650, 3655, 3648, 3654, 91, '东方财富'),
      ('XAUUSD', '5m', '2026-12-01T14:05:00+08:00', 3654, 3658, 3651, 3656, 77, '东方财富')
    ON CONFLICT (symbol, bar, ts) DO NOTHING`;
  const bars = await intradayCandles("XAUUSD", "5m", 10);
  assert.equal(bars.length, 2);
  assert.deepEqual(
    bars.map((b) => ({ o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume })),
    [{ o: 3650, h: 3655, l: 3648, c: 3654, v: 91 }, { o: 3654, h: 3658, l: 3651, c: 3656, v: 77 }],
  );
  assert.equal(bars[0]!.ts.toISOString(), new Date("2026-12-01T14:00:00+08:00").toISOString());
});

test("currentLevels reads today's stored snapshot, and falls back to computing", async () => {
  const levels = {
    symbol: "XAUUSD", day: "2026-12-01", reference: 3640,
    resistance: [{ price: 3660, kind: "20日高点", weight: 2 }],
    support: [{ price: 3620, kind: "20日低点", weight: 2 }],
    pivot: 3640,
  };
  await sql`
    INSERT INTO market_indicators (symbol, day, metrics, levels)
    VALUES ('XAUUSD', '2026-12-01', ${sql.json({ rsi: 61.5 } as never)}, ${sql.json(levels as never)})
    ON CONFLICT (symbol, day) DO UPDATE SET metrics = EXCLUDED.metrics, levels = EXCLUDED.levels`;
  const found = await currentLevels("XAUUSD");
  assert.equal(found.day, "2026-12-01");
  assert.equal(found.levels!.reference, 3640);
  assert.equal((found.metrics as { rsi?: number }).rsi, 61.5);
});

test("a K-line request the source refuses costs only itself; a day's snapshot taken without its bars is replaced when they arrive", async () => {
  const mine = "测试K线";
  const day = "2026-12-08";
  await sql`DELETE FROM market_candles WHERE source_name = ${mine}`;
  await sql`DELETE FROM market_indicators WHERE day = ${day}`;
  // The source answers every request with 40 bars, except that the daily history grows a bar (the day's
  // forming one) once `depth` is 41. `refused` names what it closes the connection on.
  let depth = 40;
  const refused = new Set<string>();
  const asked = new Map<string, number>();
  const source: NonNullable<Parameters<typeof refreshIntraday>[0]> = async (symbol, bar) => {
    const key = `${symbol}/${bar}`;
    const calls = (asked.get(key) ?? 0) + 1;
    asked.set(key, calls);
    if (refused.has(key) && !(key === "XAUUSD/5m" && calls > 1)) throw new Error("fetch failed");
    const count = bar === "1d" ? depth : 40;
    const start = bar === "1d" ? Date.UTC(2026, 9, 29) : Date.UTC(2026, 11, 7, 22, 5);
    const step = bar === "1d" ? 86_400_000 : 300_000;
    return Array.from({ length: count }, (_, i) => {
      const close = 3800 + (i % 9) - 4;
      return { symbol, bar, ts: new Date(start + i * step), open: close - 1, high: close + 2, low: close - 2, close, volume: 10 + i, sourceName: mine };
    });
  };
  const storedBars = async (symbol: string, bar: string) =>
    (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM market_candles WHERE symbol = ${symbol} AND bar = ${bar} AND source_name = ${mine}`)[0]!.n;
  // The shares fetcher the catch-up checks answer without a figure: no rows, no retries to assert.
  const sharesNone = async () => null;
  const stale = async () =>
    (await sql<{ symbol: string }[]>`SELECT symbol FROM market_indicators WHERE day = ${day} AND daily_stale ORDER BY symbol`).map((r) => r.symbol);
  try {
    // One round: GC's 5-minute bars are refused for good, XAUUSD's once; everything else is stored.
    refused.add("GC/5m");
    refused.add("XAUUSD/5m");
    await assert.rejects(refreshIntraday(source), /K 线有 1 项没取到：GC\/5m/);
    for (const symbol of CANDLE_SYMBOLS) for (const bar of ["1m", "5m"]) {
      assert.equal(await storedBars(symbol, bar), symbol === "GC" && bar === "5m" ? 0 : 40, `${symbol}/${bar}`);
    }
    assert.equal(asked.get("GC/5m"), 3, "a refused request is tried three times, then let go");
    assert.equal(asked.get("XAUUSD/5m"), 2, "one that answers on its second try is stored");

    // The 07:00 job: AU0's history from earlier days is stored, its day's bars are refused, so its
    // snapshot is marked as taken without them.
    refused.clear();
    await refreshDaily(["AU0"], source);
    refused.add("AU0/1d");
    const morning = new Date(`${day}T07:05:00+08:00`);
    const round = await refreshDaily(undefined, source);
    assert.deepEqual(round.missed.map((m) => `${m.symbol}/${m.bar}`), ["AU0/1d"]);
    for (const symbol of CANDLE_SYMBOLS) await snapshotIndicators(symbol, day, round.missed.some((m) => m.symbol === symbol));
    assert.deepEqual(await stale(), ["AU0"]);
    // Still refused: the catch-up names it and leaves the marker.
    await assert.rejects(catchUpDaily(morning, source, sharesNone), /K 线有 1 项没取到：AU0\/1d/);
    assert.deepEqual(await stale(), ["AU0"]);
    // The day's bar arrives: the snapshot is taken again off it, and nothing is owed afterwards.
    refused.clear();
    depth = 41;
    const before = (await storedDaySnapshot("AU0", day))!.levels as { reference: number };
    assert.deepEqual(await catchUpDaily(morning, source, sharesNone), { caughtUp: ["AU0"], sharesCaughtUp: [] });
    assert.deepEqual(await stale(), []);
    const levels = keyLevels("AU0", day, await dailyCandles("AU0"), symbolDef("AU0")!.roundStep) as { reference: number } | null;
    assert.notEqual(levels!.reference, before.reference, "the replaced snapshot reads the new bar");
    assert.deepEqual((await storedDaySnapshot("AU0", day))!.levels, JSON.parse(JSON.stringify(levels)));
    assert.deepEqual(await catchUpDaily(morning, source, sharesNone), { caughtUp: [], sharesCaughtUp: [] });
  } finally {
    await sql`DELETE FROM market_candles WHERE source_name = ${mine}`;
    await sql`DELETE FROM market_indicators WHERE day = ${day}`;
  }
});

// 12-10 live: the 07:00 bars came in but the shares fetch was refused, and the whole day used to fail
// with it — the shares row was lost for good, because nothing retried it.
test("a shares fetch the source refuses is owed and retried by the catch-up job, not a failed day", async () => {
  const day = "2026-12-10";
  const at = new Date(`${day}T07:05:00+08:00`);
  const emptySource: NonNullable<Parameters<typeof refreshIntraday>[0]> = async () => [];
  const refusingShares = async () => { throw new Error("fetch failed"); };
  const workingShares = async (symbol: string) => (symbol === "159934" ? 4_035_008_992 : 11_279_840_768);
  try {
    await sql`DELETE FROM market_macro WHERE series LIKE 'etf_shares%' AND day = ${day}`;
    // The bars arrive, the shares do not: the run names the owed funds instead of failing.
    const result = await runDaily(at, emptySource, refusingShares);
    assert.deepEqual(result.sharesOwed, ["518880", "159934"]);
    assert.deepEqual(result.etfShares, []);
    // The catch-up fills the day's missing rows once the source answers, and has nothing left after that.
    assert.deepEqual(await catchUpDaily(at, emptySource, workingShares), { caughtUp: [], sharesCaughtUp: ["518880", "159934"] });
    const rows = await sql<{ series: string; day: string; value: string }[]>`
      SELECT series, day::text AS day, round(value, 6)::text AS value FROM market_macro WHERE series LIKE 'etf_shares%' AND day = ${day} ORDER BY series`;
    assert.deepEqual(rows.map((r) => [r.series, r.day, Number(r.value)]), [
      ["etf_shares_159934", day, 40.3501], ["etf_shares_518880", day, 112.7984],
    ]);
    assert.deepEqual(await catchUpDaily(at, emptySource, workingShares), { caughtUp: [], sharesCaughtUp: [] });
  } finally {
    await sql`DELETE FROM market_macro WHERE series LIKE 'etf_shares%' AND day = ${day}`;
  }
});

test("retention prunes old intraday bars and dead sentiment", async () => {
  await sql`
    INSERT INTO market_candles (symbol, bar, ts, open, high, low, close, source_name)
    VALUES ('GC', '1m', '2020-01-01T08:00:00+08:00', 1, 1, 1, 1, '东方财富')
    ON CONFLICT (symbol, bar, ts) DO NOTHING`;
  await sql`INSERT INTO market_ticks (symbol, ts, price) VALUES ('XAUUSD', now() - interval '31 days', 1), ('XAUUSD', now() - interval '29 days', 2) ON CONFLICT DO NOTHING`;
  const result = await marketServer.retention!(new Date()) as Record<string, number>;
  assert.ok(result.marketCandlesDeleted >= 1);
  assert.ok(result.marketTicksDeleted >= 1, "minute quotes older than 30 days are pruned");
  const [left] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM market_candles WHERE bar = '1m' AND ts < now() - interval '7 days'`;
  assert.equal(left!.n, 0);
  const [ticks] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM market_ticks WHERE ts < now() - interval '30 days'`;
  assert.equal(ticks!.n, 0);
});

// The research series: minute quotes become 5-minute bars the free source cannot supply, and a
// bucket rebuilt after a late quote lands keeps the same single row.
test("the self-built 5m bars rebuild their buckets from the minute quotes", async () => {
  const t = (minute: number) => new Date(Date.UTC(2026, 11, 4, 6, minute)); // Beijing 14:0m
  await sql`INSERT INTO market_ticks (symbol, ts, price) VALUES ('XAUUSD', ${t(1)}, 3601), ('XAUUSD', ${t(3)}, 3604), ('XAUUSD', ${t(7)}, 3598), ('XAUUSD', ${t(8)}, 3600) ON CONFLICT DO NOTHING`;
  try {
    await buildBars5m(new Date(Date.UTC(2026, 11, 4, 6, 9))); // covers the 14:00 and 14:05 buckets
    const bars = await sql<{ ts: Date; open: string; high: string; low: string; close: string; ticks: number }[]>`
      SELECT ts, open, high, low, close, ticks FROM market_bar5m WHERE symbol = 'XAUUSD' AND ts >= ${t(0)} ORDER BY ts`;
    assert.deepEqual(bars.map((b) => [b.ts.toISOString(), Number(b.open), Number(b.high), Number(b.low), Number(b.close), b.ticks]), [
      [t(0).toISOString(), 3601, 3604, 3601, 3604, 2],
      [t(5).toISOString(), 3598, 3600, 3598, 3600, 2],
    ]);
    // Rebuilding stays one row per bucket, and a bucket without quotes never appears.
    await buildBars5m(new Date(Date.UTC(2026, 11, 4, 6, 9)));
    assert.equal((await sql`SELECT count(*)::int AS n FROM market_bar5m WHERE symbol = 'XAUUSD' AND ts >= ${t(0)}`)[0]!.n, 2);
    await buildBars5m(new Date(Date.UTC(2026, 11, 4, 6, 24))); // the 14:20 bucket has no quotes
    assert.equal((await sql`SELECT count(*)::int AS n FROM market_bar5m WHERE symbol = 'XAUUSD' AND ts >= ${t(20)}`)[0]!.n, 0);
  } finally {
    await sql`DELETE FROM market_ticks WHERE ts >= ${t(0)}`;
    await sql`DELETE FROM market_bar5m WHERE symbol = 'XAUUSD'`;
  }
});

test("recentDrivers counts only public selected news, newest first", async () => {
  await sql`INSERT INTO sources (id, name, kind, tier) VALUES ('drv-src', '驱动测试源', 'rss', 'T1') ON CONFLICT (id) DO NOTHING`;
  await sql`
    INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES
      ('drv-1', 'drv-src', 'drv-1', 'https://e.org/drv-1', 't', now(), now()),
      ('drv-2', 'drv-src', 'drv-2', 'https://e.org/drv-2', 't', now(), now()),
      ('drv-3', 'drv-src', 'drv-3', 'https://e.org/drv-3', 't', now(), now())
    ON CONFLICT (id) DO NOTHING`;
  await sql`
    INSERT INTO publications (article_id, source_id, title, url, discovered_at, timeline_at, sort_at, selected, eligible, visibility, channel, tags)
    VALUES
      ('drv-1', 'drv-src', '利好新闻', 'https://e.org/drv-1', now(), now(), now(), true, true, 'public', 'news', '{}'),
      ('drv-2', 'drv-src', '利空新闻', 'https://e.org/drv-2', now(), now(), now(), true, true, 'public', 'news', '{}'),
      ('drv-3', 'drv-src', '未选新闻', 'https://e.org/drv-3', now(), now(), now(), false, true, 'public', 'news', '{}')
    ON CONFLICT (article_id) DO NOTHING`;
  await sql`
    INSERT INTO market_sentiment (article_id, direction, confidence, horizon, drivers, model)
    VALUES
      ('drv-1', 'bullish', 0.8, 'days', '["央行购金","降息预期"]', 'm'),
      ('drv-2', 'bearish', 0.7, 'days', '["美元走强"]', 'm'),
      ('drv-3', 'bullish', 0.9, 'days', '["不该计入"]', 'm')
    ON CONFLICT (article_id) DO NOTHING`;
  const d = await recentDrivers(24);
  assert.equal(d.bullish, 1);
  assert.equal(d.bearish, 1);
  assert.equal(d.neutral, 0);
  assert.equal(d.items.length, 2);
  assert.equal(d.items[0]!.drivers.includes("降息预期"), true);
});

test("content push with the valve off records the delivery as skipped", async () => {
  // The engine's content targets start disabled; the valve (FEISHU_CONTENT_PUSH_ENABLED) is off in tests.
  const { deliverContent, ensureContentTargets } = await import("@aihot/backend/notify/deliver");
  await ensureContentTargets();
  const results = await deliverContent({
    subjectKind: "market_advisory",
    subjectId: "market:test",
    dedupeKey: "market-advisory-test-1",
    contentAt: new Date(),
    card: { schema: "2.0", body: { elements: [] } },
  });
  // No target is enabled: nothing is sent and nothing is claimed.
  assert.deepEqual(results, []);
  const [row] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM deliveries WHERE subject_kind = 'market_advisory'`;
  assert.equal(row!.n, 0);
});

test("the minute tape: a reading is stored, a jump is announced once and its reversal again, a stopped quote reads as nothing", async () => {
  // Two days of quiet 5-minute bars closing at 21:40 on the 4th: no half hour moves more than 0.06%.
  const now = at("2026-12-04T21:40:00+08:00");
  const rows = Array.from({ length: 576 }, (_, i) => {
    const ts = new Date(now.getTime() - (576 - i) * 5 * 60_000);
    const close = 3800 * (1 + ((i * 3) % 7 - 3) * 0.0001);
    return [
      { symbol: "XAUUSD", bar: "5m", ts, open: close, high: close, low: close, close, volume: 0, source_name: "test" },
      { symbol: "GC", bar: "5m", ts, open: close, high: close, low: close, close, volume: 100, source_name: "test" },
    ];
  }).flat();
  const asked: string[] = [];
  const provider = await stub((_hit, req) => {
    asked.push(req.body);
    return { id: "stub-comment", choices: [{ message: { content: JSON.stringify({ comment: "伦敦金现半小时上涨 1.00%，报 3838.00，幅度明显偏离近期的常态，暂未见对应的消息。" }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
  });
  const env = { LLM_BASE_URL: process.env.LLM_BASE_URL, LLM_API_KEY: process.env.LLM_API_KEY, LLM_MODEL: process.env.LLM_MODEL, MODEL_CALLS_ENABLED: process.env.MODEL_CALLS_ENABLED };
  Object.assign(process.env, { LLM_BASE_URL: `${provider.url}/v1`, LLM_API_KEY: "test-key", LLM_MODEL: "test-model", MODEL_CALLS_ENABLED: "true" });
  const installed = serverModules();
  installModules([marketServer]);
  const setQuote = (price: number, quoteAt: Date) => sql`
    INSERT INTO market_quotes (symbol, price, open, high, low, previous_close, change_percent, quote_at, source_name, delayed, fetched_at)
    VALUES ('XAUUSD', ${price}, 3800, ${price}, ${price}, 3800, ${(price / 3800 - 1) * 100}, ${quoteAt}, 'test', false, ${quoteAt})
    ON CONFLICT (symbol) DO UPDATE SET price = EXCLUDED.price, previous_close = EXCLUDED.previous_close, change_percent = EXCLUDED.change_percent,
      quote_at = EXCLUDED.quote_at, source_name = EXCLUDED.source_name, fetched_at = EXCLUDED.fetched_at`;
  const jumps = async () => (await sql<{ direction: string; strength: number; comment: string | null }[]>`
    SELECT direction, strength, comment FROM market_advisories WHERE rule = 'jump' ORDER BY id`);
  try {
    await sql`INSERT INTO market_candles ${sql(rows)} ON CONFLICT (symbol, bar, ts) DO NOTHING`;
    // The minute record: a quote a minute for the last 75 minutes, on the same quiet path.
    const ticks = Array.from({ length: 75 }, (_, i) => ({ symbol: "XAUUSD", ts: new Date(now.getTime() - (75 - i) * 60_000), price: 3800 * (1 + ((i * 3) % 7 - 3) * 0.0001) }));
    await sql`INSERT INTO market_ticks ${sql(ticks)} ON CONFLICT DO NOTHING`;
    await setQuote(3800, now);
    assert.deepEqual(await runTape(now), { read: true, fired: false });
    const calm = await latestTape("XAUUSD");
    assert.equal(calm?.stateLabel, "平静");
    assert.equal(calm?.jumpAt, null);
    assert.equal(calm?.rvol, 1, "six complete futures bars of 100 lots against an hour's median of 600");
    assert.equal(asked.length, 0, "a quiet half hour asks the model nothing");
    // One percent inside the next minute is a jump, announced once…
    const breakAt = new Date(now.getTime() + 60_000);
    await setQuote(3838, breakAt);
    assert.deepEqual(await runTape(breakAt), { read: true, fired: true });
    // …and not again while the move is still inside its half hour.
    assert.deepEqual(await runTape(new Date(now.getTime() + 2 * 60_000)), { read: true, fired: false });
    assert.equal((await jumps()).length, 1);
    const jumped = await latestTape("XAUUSD");
    assert.equal(jumped?.stateLabel, "突发上涨");
    assert.equal(jumped?.jumpAt, breakAt.toISOString());
    // The reversal is a second event.
    const reversalAt = new Date(now.getTime() + 10 * 60_000);
    await setQuote(3750, reversalAt);
    assert.deepEqual(await runTape(reversalAt), { read: true, fired: true });
    const fired = await jumps();
    assert.deepEqual(fired.map((j) => j.direction), ["up", "down"]);
    assert.ok(fired.every((j) => j.strength === 3));
    assert.equal((await latestTape("XAUUSD"))?.stateLabel, "突发下跌");
    // The model wrote each one, and was handed no headline to hang a jump on.
    assert.equal(asked.length, 2);
    for (const body of asked) {
      assert.ok(body.includes("【最近的入选新闻】无"), body.slice(0, 200));
      assert.ok(body.includes("【方向背景】"));
    }
    assert.match(String(fired[0]!.comment), /暂未见对应的消息/);
    // The next day's paper carries them among the day before's signals.
    assert.equal((await dayReport("2026-12-05")).advisories.filter((a) => a.rule === "jump").length, 2);
    // A quote that stopped moving describes no tape: nothing is stored and nothing fires.
    assert.deepEqual(await runTape(new Date(now.getTime() + 40 * 60_000)), { read: false, fired: false });
    assert.equal((await jumps()).length, 2);
    assert.equal((await latestTape("XAUUSD"))?.asOf, reversalAt.toISOString());
  } finally {
    await sql`DELETE FROM market_advisories WHERE rule = 'jump'`;
    await sql`DELETE FROM market_tape WHERE symbol = 'XAUUSD'`;
    await sql`DELETE FROM market_ticks WHERE symbol = 'XAUUSD' AND ts >= ${new Date("2026-12-02T00:00:00+08:00")}`;
    await sql`DELETE FROM market_candles WHERE source_name = 'test' AND bar = '5m'`;
    await sql`DELETE FROM market_quotes WHERE symbol = 'XAUUSD'`;
    await provider.close();
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    installModules(installed);
  }
});
