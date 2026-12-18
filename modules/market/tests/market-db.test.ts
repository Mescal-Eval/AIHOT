// The module's database behaviour: quote upserts never go backwards in time, the read layer serves
// what was stored, a day's advisories keep to that Beijing day, the report block reads the day before,
// a rule read off stored data is commented once and its answer's receipt closed, a standing breakout is
// news once whatever precision its level carries, a symbol the poll keeps missing is named for the
// owner, the minute tape stores its reading and announces a jump once, retention prunes old bars, the
// content push records the advisory as skipped while the channel valve is off, the 5-minute bars roll
// up into hourly ones, every time frame stores its reading, and the classic signals' record is
// recomputed off the longest series and read back beside their state.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "@aihot/backend/db";
import { closeDb } from "@aihot/backend/db";
import { installModules, serverModules } from "@aihot/backend/modules";
import { addDays, beijingMidnight } from "@aihot/contracts/time";
import { stub } from "../../../tests/setup.ts";
import { buildBars5m } from "../backend/bar5m.ts";
import { missingQuotes, pollEquities, pollQuotes, storeQuotes } from "../backend/quotes.ts";
import { evaluate, twinFired } from "../backend/evaluate.ts";
import { classifySentiment, saveSentiment } from "../backend/sentiment.ts";
import { goldMarketBackground } from "../backend/score-context.ts";
import { dayReport, lastClosedBar, latestFrames, latestQuotes, advisoriesForDay, currentLevels, latestTape, recentDrivers, storedDaySnapshot } from "../backend/read.ts";
import { buildBars60m, dailyCandles, frameBars, intervalCandles, intradayCandles, lastFrameBars, refreshDaily, refreshIntraday } from "../backend/candles.ts";
import { catchUpDaily, runDaily, snapshotIndicators } from "../backend/daily.ts";
import { keyLevels } from "../backend/levels.ts";
import { CANDLE_SYMBOLS, EQUITY_SYMBOLS, SYMBOLS, isEquity, symbolDef } from "../backend/symbols.ts";
import { runTape, tapeTimeline } from "../backend/tape.ts";
import { currentSetups, refreshSetupStats } from "../backend/setups.ts";
import { importResearchBars, RESEARCH_LABEL, RESEARCH_SOURCE, yahooBars } from "../backend/research.ts";
import { marketServer, missingQuoteFindings } from "../server.ts";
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
  // A symbol the poll keeps going without is read back off its record: each failure's own words say which.
  const failure = await pollQuotes(at("2026-12-04T10:02:00+08:00"), round(every.filter((key) => key !== "US10Y"), "2026-12-04T10:02:00+08:00")).then(() => null, (e: Error) => e.message);
  const stamp = at("2026-12-04T10:20:00+08:00");
  const failed = (minutesAgo: number, error: string, job = "market.poll") => ({ job, started_at: new Date(stamp.getTime() - minutesAgo * 60_000), status: "failed", error });
  // Ten rounds without the yield inside the window; one round without the dollar index; the same gap half an hour ago; another job's record.
  const runs = [...Array.from({ length: 10 }, (_, i) => failed(i, failure!)), failed(1, "Error: 报价有 1 个品种没取到：美元指数"), failed(30, failure!), failed(1, failure!, "market.equities")];
  await sql`INSERT INTO job_runs ${sql(runs)}`;
  assert.deepEqual(await missingQuotes(stamp), [{ name: "美债10年收益率", rounds: 10 }]);
  const findings = await missingQuoteFindings(stamp);
  assert.deepEqual(findings.map((f) => f.key), ["market-quote-missing:美债10年收益率"]);
  assert.match(String(findings[0]!.detail), /最近 15 分钟的报价轮询里有 10 轮没有带回美债10年收益率/);
  assert.deepEqual(await missingQuoteFindings(at("2026-12-06T12:00:00+08:00")), [], "nothing is owed while the metal does not trade");
  // Every symbol gone at once is the polling itself, not eight sources: that is the table-wide finding's to say, once.
  const everything = await pollQuotes(stamp, async () => []).then(() => null, (e: Error) => e.message);
  await sql`INSERT INTO job_runs ${sql(Array.from({ length: 10 }, (_, i) => failed(i, everything!)))}`;
  assert.deepEqual(await missingQuoteFindings(stamp), []);
  await sql`DELETE FROM job_runs WHERE job = 'market.poll' AND error LIKE '%没取到%'`;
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
    // The receipt of the answer does not stay open: it is closed with the comment that used it.
    const [receipt] = await sql<{ status: string }[]>`SELECT status FROM receipts WHERE purpose = 'market_commentary' ORDER BY id DESC LIMIT 1`;
    assert.equal(receipt!.status, "completed");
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

test("a breakout that stands is news once: its level is found again at the precision the column keeps", async () => {
  // Fifty-seven flat bars, then three closing lower: the nearest resistance is the pivot R1 at
  // 100.533333…, held in full precision by the rules and kept to four decimals by the column.
  const flat = { symbol: "XAUUSD", bar: "1d", open: 100, high: 101, low: 99, close: 100, volume: 1, source_name: "test" } as const;
  const lower = { symbol: "XAUUSD", bar: "1d", open: 100, high: 100.5, low: 98.6, close: 99.6, volume: 1, source_name: "test" } as const;
  const bars = Array.from({ length: 60 }, (_, i) => ({ ...(i < 57 ? flat : lower), ts: beijingMidnight(addDays("2026-09-01", i)) }));
  const nearest = keyLevels("XAUUSD", "2026-12-04", bars, 50)!.resistance.at(-1)!.price;
  assert.notEqual(nearest, Number(nearest.toFixed(4)), "the level carries more decimals than the column keeps");
  const installed = serverModules();
  installModules([marketServer]);
  try {
    await sql`INSERT INTO market_candles ${sql(bars)} ON CONFLICT (symbol, bar, ts) DO NOTHING`;
    await sql`
      INSERT INTO market_quotes (symbol, price, open, high, low, previous_close, change_percent, quote_at, source_name, delayed, fetched_at)
      VALUES ('XAUUSD', 101, 100, 101.5, 99.6, 99.6, 1.41, now(), 'test', false, now())
      ON CONFLICT (symbol) DO UPDATE SET price = EXCLUDED.price, open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
        previous_close = EXCLUDED.previous_close, change_percent = EXCLUDED.change_percent, quote_at = EXCLUDED.quote_at,
        source_name = EXCLUDED.source_name, delayed = EXCLUDED.delayed, fetched_at = EXCLUDED.fetched_at`;
    const first = at("2026-12-04T10:00:00+08:00");
    await evaluate(first);
    // Past the hour's quiet, in another hour of the clock, and still beyond the same level.
    await evaluate(new Date(first.getTime() + 65 * 60_000));
    const rows = await sql<{ level: number }[]>`SELECT level FROM market_advisories WHERE symbol = 'XAUUSD' AND rule = 'breakout' AND occurred_at >= ${first} ORDER BY id`;
    assert.deepEqual(rows.map((r) => r.level), [Number(nearest.toFixed(4))], "reported once, at the level the column kept");
  } finally {
    await sql`DELETE FROM market_candles WHERE symbol = 'XAUUSD' AND source_name = 'test'`;
    await sql`DELETE FROM market_stance WHERE symbol = 'XAUUSD'`;
    await sql`UPDATE market_quotes SET price = 100.1, open = 100, high = 101, low = 99, previous_close = 100, change_percent = 0 WHERE symbol = 'XAUUSD'`;
    installModules(installed);
  }
});

test("a sentiment reading is stored with the receipt of its answer closed", async () => {
  const provider = await stub(() => ({ id: "stub-sentiment", choices: [{ message: { content: JSON.stringify({ direction: "看空", confidence: 0.7, horizon: "days", drivers: ["美元走强"] }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  const env = { LLM_BASE_URL: process.env.LLM_BASE_URL, LLM_API_KEY: process.env.LLM_API_KEY, LLM_MODEL: process.env.LLM_MODEL, MODEL_CALLS_ENABLED: process.env.MODEL_CALLS_ENABLED };
  Object.assign(process.env, { LLM_BASE_URL: `${provider.url}/v1`, LLM_API_KEY: "test-key", LLM_MODEL: "test-model", MODEL_CALLS_ENABLED: "true" });
  const installed = serverModules();
  installModules([marketServer]);
  try {
    const out = await classifySentiment({ id: "test-sentiment", title: "美元走强，金价回落", summary: null, reason: null });
    assert.ok(out);
    assert.equal(out.direction, "bearish", "the Chinese wording is read as a direction");
    await saveSentiment(out);
    const [receipt] = await sql<{ status: string }[]>`SELECT status FROM receipts WHERE purpose = 'market_sentiment' ORDER BY id DESC LIMIT 1`;
    assert.equal(receipt!.status, "completed");
    const [row] = await sql<{ direction: string }[]>`SELECT direction FROM market_sentiment WHERE article_id = 'test-sentiment'`;
    assert.equal(row!.direction, "bearish");
  } finally {
    await sql`DELETE FROM market_sentiment WHERE article_id = 'test-sentiment'`;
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
    // Every row a round writes is stamped with the time it was written.
    const unstamped = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM market_candles WHERE source_name = ${mine} AND written_at IS NULL`;
    assert.equal(unstamped[0]!.n, 0);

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
    // Every real reading is appended to the day's tape log; the stopped minute added none, and the
    // timeline compresses them into three state segments (calm, jump up, jump down).
    const logged = await sql<{ state: string }[]>`SELECT state FROM market_tape_log WHERE symbol = 'XAUUSD' AND ts <= ${reversalAt} ORDER BY ts`;
    assert.equal(logged.length, 4, "the calm reading, the jump minute, its repeat minute and the reversal");
    assert.deepEqual(await tapeTimeline("XAUUSD", reversalAt).then((s) => s.map((x) => [x.state, x.direction])), [
      ["calm", null], ["jump", "up"], ["jump", "down"],
    ]);
  } finally {
    await sql`DELETE FROM market_advisories WHERE rule = 'jump'`;
    await sql`DELETE FROM market_tape WHERE symbol = 'XAUUSD'`;
    await sql`DELETE FROM market_tape_log WHERE symbol = 'XAUUSD'`;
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

// ── The time frames ───────────────────────────────────────────────────────────────────────────

test("the hourly bars are rolled up from the 5-minute rows once their hour has closed; the chart reads 60m and 4h off them", async () => {
  const mine = "测试小时线";
  const day = (clock: string) => at(`2026-12-09T${clock}:00+08:00`);
  const stamps = (clocks: string[]) => clocks.map((clock) => day(clock).toISOString());
  const insert = (clock: string, open: number, close: number) => sql`
    INSERT INTO market_candles (symbol, bar, ts, open, high, low, close, volume, source_name)
    VALUES ('GC', '5m', ${day(clock)}, ${open}, ${open + 1}, ${open - 1}, ${close}, 10, ${mine}) ON CONFLICT DO NOTHING`;
  // 5-minute bars stamped where they closed, 08:05 to 12:10: three closed hours and two rows of the fourth.
  const start = day("08:05").getTime();
  const rows = Array.from({ length: 50 }, (_, i) => ({ symbol: "GC", bar: "5m", ts: new Date(start + i * 300_000), open: 3800 + i, high: 3801 + i, low: 3799 + i, close: 3800.5 + i, volume: 10, source_name: mine }));
  try {
    await sql`INSERT INTO market_candles ${sql(rows)} ON CONFLICT (symbol, bar, ts) DO NOTHING`;
    await buildBars60m();
    const hourly = async () => sql<{ ts: Date; open: number; high: number; low: number; close: number; volume: number }[]>`
      SELECT ts, open, high, low, close, volume FROM market_candles WHERE symbol = 'GC' AND bar = '60m' AND source_name = ${mine} ORDER BY ts`;
    // Stamped at their close; the hour holding the newest row (12:10) is not written yet.
    const first = await hourly();
    assert.deepEqual(first.map((h) => h.ts.toISOString()), stamps(["09:00", "10:00", "11:00", "12:00"]));
    assert.deepEqual({ ...first[0]!, ts: first[0]!.ts.toISOString() }, { ts: day("09:00").toISOString(), open: 3800, high: 3812, low: 3799, close: 3811.5, volume: 120 });
    // A row of the next hour (13:05) closes the 12:00 hour with the rows it has; a 12:30 row arriving
    // late lands in it on the next round. Nothing is written twice.
    await insert("13:05", 3850, 3850.5);
    await buildBars60m();
    const closed = await hourly();
    assert.deepEqual(closed.map((h) => h.ts.toISOString()), stamps(["09:00", "10:00", "11:00", "12:00", "13:00"]));
    assert.deepEqual({ open: closed.at(-1)!.open, close: closed.at(-1)!.close, volume: closed.at(-1)!.volume }, { open: 3848, close: 3849.5, volume: 20 });
    await insert("12:30", 3850, 3850.5);
    await buildBars60m();
    const late = await hourly();
    assert.equal(late.length, 5);
    assert.deepEqual({ close: late.at(-1)!.close, volume: late.at(-1)!.volume }, { close: 3850.5, volume: 30 });
    // The chart reads the hourly bars as stored, and rolls them into 4-hour buckets keyed by their start.
    const sixty = (await intervalCandles("GC", "60m", 1000)).filter((c) => c.ts.getTime() >= day("00:00").getTime() && c.ts.getTime() < at("2026-12-10T00:00:00+08:00").getTime());
    assert.deepEqual(sixty.map((c) => c.ts.toISOString()), stamps(["09:00", "10:00", "11:00", "12:00", "13:00"]));
    const quarter = (await intervalCandles("GC", "4h", 1000)).find((c) => c.ts.getTime() === day("08:00").getTime());
    // 08:00–12:00 holds the 09:00, 10:00, 11:00 and 12:00 hours: the first one's open, the last one's close.
    assert.deepEqual(quarter && { ...quarter, ts: quarter.ts.toISOString() }, { ts: day("08:00").toISOString(), open: 3800, high: 3848, low: 3799, close: 3847.5, volume: 480 });
    // 1m and 5m go out as stored, stamped as the source stamped them.
    assert.equal((await intervalCandles("GC", "5m", 1000)).at(-1)!.ts.toISOString(), day("13:05").toISOString());
  } finally {
    await sql`DELETE FROM market_candles WHERE symbol = 'GC' AND bar = '5m' AND source_name = ${mine}`;
    await sql`DELETE FROM market_candles WHERE bar = '60m'`;
  }
});

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-4, `${actual} vs ${expected}`);

test("the daily frame and the daily bars the rules read keep a stored bar once the clock says it closed and its row has been written since, and leave out the one still forming", async () => {
  const mine = "测试日线收盘";
  const symbol = "TESTDAILY";
  // A row as a job leaves it: the nightly one writes the bar at 07:00 the morning after its session,
  // the 07:00 job also stores the new day's row as it stands at the open.
  const store = (date: string, close: number, writtenAt: string) => sql`
    INSERT INTO market_candles (symbol, bar, ts, open, high, low, close, volume, source_name, written_at)
    VALUES (${symbol}, '1d', ${beijingMidnight(date)}, ${close}, ${close + 1}, ${close - 1}, ${close}, 10, ${mine}, ${at(writtenAt)})
    ON CONFLICT (symbol, bar, ts) DO UPDATE SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close, written_at = EXCLUDED.written_at`;
  try {
    await store("2026-12-14", 100, "2026-12-15T07:00:05+08:00");
    await store("2026-12-15", 101, "2026-12-16T07:00:05+08:00");
    await store("2026-12-16", 102, "2026-12-17T07:00:05+08:00");
    // At 14:00 on the 17th the 16th's session closed at 06:15 and the morning's job wrote the bar: that bar is the newest closed one, stamped where it closed.
    const afternoon = at("2026-12-17T14:00:00+08:00");
    const closed = await frameBars(symbol, "1d", new Date(0), afternoon);
    assert.deepEqual(closed.map((b) => b.ts.toISOString()), ["2026-12-15", "2026-12-16", "2026-12-17"].map((d) => beijingMidnight(d).toISOString()));
    assert.equal(closed.at(-1)!.close, 102);
    // Before 07:00 the same bar still counts as forming.
    assert.equal((await frameBars(symbol, "1d", new Date(0), at("2026-12-17T06:30:00+08:00"))).at(-1)!.close, 101);
    // The 17th's row as the 07:00 job stored it at the open, a session still running, does not make it a closed one.
    await store("2026-12-17", 99, "2026-12-17T07:00:05+08:00");
    assert.deepEqual((await frameBars(symbol, "1d", new Date(0), afternoon)).map((b) => b.close), [100, 101, 102]);
    // The daily bars the rules and the levels are read off leave the same bar out, oldest first.
    const night = at("2026-12-17T06:30:00+08:00");
    const tomorrow = at("2026-12-18T14:00:00+08:00");
    assert.deepEqual((await frameBars(symbol, "1d", new Date(0), night)).map((b) => b.close), [100, 101], "before 07:00 the 16th's is still forming too");
    // 14:00 on the 18th, and nobody has rewritten the 17th's row since its session ended (the source refused the morning's job): what is stored is still the snapshot from the open.
    assert.deepEqual((await frameBars(symbol, "1d", new Date(0), tomorrow)).map((b) => b.close), [100, 101, 102], "the clock alone does not make it closed");
    // The catch-up writes the final bar at ten.
    await store("2026-12-17", 99, "2026-12-18T10:00:00+08:00");
    assert.deepEqual((await frameBars(symbol, "1d", new Date(0), tomorrow)).map((b) => b.close), [100, 101, 102, 99]);
    const read = (now: Date) => dailyCandles(symbol, 100, now).then((bars) => bars.map((b) => b.close));
    assert.deepEqual(await read(afternoon), [100, 101, 102]);
    assert.deepEqual(await read(night), [100, 101]);
    assert.deepEqual(await read(tomorrow), [100, 101, 102, 99]);
    // A row from before the time of writing was recorded is read by the clock alone.
    await sql`UPDATE market_candles SET written_at = NULL WHERE symbol = ${symbol} AND ts = ${beijingMidnight("2026-12-16")}`;
    assert.deepEqual(await read(afternoon), [100, 101, 102]);
    assert.deepEqual(await read(night), [100, 101]);
    // The chart's daily bars are the same closed sessions, stamped as stored, and its weekly bars are cut from them.
    const chart = async (interval: "1d" | "1w", now: Date) => (await intervalCandles(symbol, interval, 10, now)).map((c) => c.close);
    assert.deepEqual(await chart("1d", afternoon), [100, 101, 102]);
    assert.deepEqual(await chart("1d", night), [100, 101]);
    assert.deepEqual(await chart("1d", tomorrow), [100, 101, 102, 99]);
    assert.deepEqual((await intervalCandles(symbol, "1w", 10, afternoon)).map((c) => [c.ts.toISOString(), c.open, c.close]), [[beijingMidnight("2026-12-14").toISOString(), 100, 102]]);
  } finally {
    await sql`DELETE FROM market_candles WHERE symbol = ${symbol} AND bar = '1d'`;
  }
});

/** A close path with a seven-bar swing and a slow drift, inside narrow ranges: crosses, turns, breakouts and extremes all happen on it. */
const pathClose = (i: number) => 3800 + (i % 7) * 2 + (i % 3) * 0.5 + (i % 11) * 0.25 + i * 0.05;
const pathHigh = (i: number, close: number) => close + 0.1 + (i % 5) * 0.02;
const pathLow = (i: number, close: number) => close - 0.1 - (i % 4) * 0.03;

/** Bars of one stored kind for one symbol on that path, stamped where they closed and ending at 16:00 on the 10th (daily bars at Beijing midnight, the newest of them 11-10). */
async function seedFrameBars(mine: string, symbol: string, bar: "5m" | "60m" | "1d", count: number): Promise<void> {
  const end = at("2026-11-10T16:00:00+08:00").getTime();
  const rows = Array.from({ length: count }, (_, i) => {
    const close = pathClose(i);
    const minutes = bar === "5m" ? 5 : bar === "60m" ? 60 : null;
    return {
      symbol, bar, ts: minutes ? new Date(end - (count - 1 - i) * minutes * 60_000) : beijingMidnight(addDays("2026-11-10", i - (count - 1))),
      open: close, high: pathHigh(i, close), low: pathLow(i, close), close, volume: 100, source_name: mine,
    };
  });
  await sql`INSERT INTO market_candles ${sql(rows)} ON CONFLICT (symbol, bar, ts) DO NOTHING`;
}

const FRAME_NOW = at("2026-11-10T16:30:00+08:00");

test("the minute tape stores the longer frames' readings beside the half hour's: a frame is left out until its record is long enough", async () => {
  const mine = "测试周期";
  const frames = async () => (await latestFrames("XAUUSD")).map((r) => r.frame);
  try {
    // Eight days of 5-minute bars: enough for the half hour and for 15 minutes, nothing longer.
    await Promise.all([seedFrameBars(mine, "XAUUSD", "5m", 2400), seedFrameBars(mine, "GC", "5m", 2400)]);
    await sql`INSERT INTO market_ticks ${sql(Array.from({ length: 75 }, (_, i) => ({ symbol: "XAUUSD", ts: new Date(FRAME_NOW.getTime() - (75 - i) * 60_000), price: 3811.25 + (i % 7) * 0.01 })))} ON CONFLICT DO NOTHING`;
    await sql`
      INSERT INTO market_quotes (symbol, price, open, high, low, previous_close, change_percent, quote_at, source_name, delayed, fetched_at)
      VALUES ('XAUUSD', 3814.6, 3811, 3814.6, 3811, 3811.25, 0.09, ${FRAME_NOW}, 'test', false, ${FRAME_NOW})
      ON CONFLICT (symbol) DO UPDATE SET price = EXCLUDED.price, quote_at = EXCLUDED.quote_at, fetched_at = EXCLUDED.fetched_at`;
    assert.deepEqual(await runTape(FRAME_NOW), { read: true, fired: false });
    assert.deepEqual(await frames(), ["5m", "15m"]);
    // Fifty-four days of hourly bars and 320 daily ones, for both metals: every frame can be read
    // (the daily frame judges six days back, and still needs a day's worth of windows beyond them).
    for (const symbol of ["XAUUSD", "GC"]) {
      await seedFrameBars(mine, symbol, "60m", 1300);
      await seedFrameBars(mine, symbol, "1d", 320);
    }
    assert.deepEqual(await runTape(FRAME_NOW), { read: true, fired: false });
    assert.deepEqual(await frames(), ["5m", "15m", "60m", "4h", "1d"]);
    const stored = await sql<{ frame: string; state: string; move: number; z: number; rvol: number | null; updated_at: Date }[]>`
      SELECT frame, state, move, z, rvol, updated_at FROM market_tape_frame WHERE symbol = 'XAUUSD' ORDER BY frame`;
    assert.equal(stored.length, 4, "only the longer frames live in their own table");
    for (const row of stored) {
      assert.ok(["calm", "active", "jump"].includes(row.state), `${row.frame} state ${row.state}`);
      assert.ok(Number.isFinite(row.move) && Number.isFinite(row.z), `${row.frame} move ${row.move} z ${row.z}`);
      assert.equal(row.updated_at.toISOString(), FRAME_NOW.toISOString());
    }
    // The 60-minute reading is the price now against the close six closed hours back.
    const [base] = await sql<{ close: number }[]>`
      SELECT close FROM market_candles WHERE symbol = 'XAUUSD' AND bar = '60m' AND source_name = ${mine} AND ts = ${at("2026-11-10T11:00:00+08:00")}`;
    near(stored.find((r) => r.frame === "60m")!.move, (3814.6 / base!.close - 1) * 100);
    // A hundred lots an hour against a median of six hundred: futures volume is read wherever its own bars were seeded.
    assert.ok(stored.filter((r) => r.frame !== "15m").every((r) => r.rvol !== null));
    // The page reads the half hour first, every frame with its short name.
    const shown = await latestFrames("XAUUSD");
    assert.deepEqual(shown.map((r) => [r.frame, r.label]), [["5m", "5分"], ["15m", "15分"], ["60m", "60分"], ["4h", "4小时"], ["1d", "日线"]]);
    assert.ok(shown.every((r) => r.stateLabel.length > 0 && r.asOf === FRAME_NOW.toISOString()));
  } finally {
    await sql`DELETE FROM market_candles WHERE source_name = ${mine}`;
    await sql`DELETE FROM market_tape_frame WHERE symbol = 'XAUUSD'`;
    await sql`DELETE FROM market_tape WHERE symbol = 'XAUUSD'`;
    await sql`DELETE FROM market_tape_log WHERE symbol = 'XAUUSD'`;
    await sql`DELETE FROM market_bar5m WHERE symbol = 'XAUUSD'`;
    await sql`DELETE FROM market_ticks WHERE ts >= ${at("2026-11-10T15:00:00+08:00")} AND ts <= ${FRAME_NOW}`;
    await sql`DELETE FROM market_quotes WHERE symbol = 'XAUUSD'`;
  }
});

test("the signal table: the record is recomputed nightly off the longest series stored, and read back beside each frame's state", async () => {
  const mine = "测试信号";
  try {
    for (const symbol of ["XAUUSD", "GC"]) {
      await seedFrameBars(mine, symbol, "5m", 2400);
      await seedFrameBars(mine, symbol, "60m", 1300);
      await seedFrameBars(mine, symbol, "1d", 320);
    }
    // A research answer: 1,500 hourly futures bars from a chart endpoint, one of them without a price,
    // read ten minutes into the last, which is still forming; after it Yahoo lists the latest quote on a stamp of its own.
    const count = 1500;
    const first = Math.floor(at("2025-10-01T08:00:00+08:00").getTime() / 1000);
    const stamps = Array.from({ length: count }, (_, i) => first + i * 3600);
    stamps[count - 1] += 1234;
    const answer = {
      chart: { result: [{ timestamp: stamps, indicators: { quote: [{
        open: stamps.map((_, i) => pathClose(i)), high: stamps.map((_, i) => pathHigh(i, pathClose(i))), low: stamps.map((_, i) => pathLow(i, pathClose(i))),
        close: stamps.map((_, i) => (i === 5 ? null : pathClose(i))), volume: stamps.map(() => 1000),
      }] } }] },
    };
    const parsed = yahooBars(answer, new Date((stamps[count - 2]! + 600) * 1000));
    assert.equal(parsed.length, count - 3, "a bar without a price, the bar still forming and the quote row after it are skipped");
    assert.equal(parsed[0]!.ts.getTime(), at("2025-10-01T09:00:00+08:00").getTime(), "stamped where the bar closed, not where it began");
    assert.equal(parsed.at(-1)!.ts.getTime(), at("2025-10-01T09:00:00+08:00").getTime() + (count - 3) * 3_600_000, "the series ends with the last closed bar");
    // Once the clock has passed that bar's end, the same answer yields it; the quote row stays out.
    assert.equal(yahooBars(answer, new Date((stamps[count - 2]! + 3600) * 1000)).length, count - 2);
    assert.equal(await importResearchBars(parsed), count - 3);
    const read = await refreshSetupStats(FRAME_NOW);
    assert.deepEqual(read.map((r) => [r.frame, r.source]), [
      ["5m", "伦敦金现（站内 K 线）"], ["15m", "伦敦金现（站内 K 线）"],
      // The imported futures series reaches further than the site's own 1,300 hourly bars.
      ["60m", RESEARCH_LABEL], ["4h", RESEARCH_LABEL], ["1d", "伦敦金现（站内 K 线）"],
    ]);
    const hourly = await sql<{ setup: string; samples: number; direction: string; source_label: string; bars: number; horizon_bars: number }[]>`
      SELECT setup, samples, direction, source_label, bars, horizon_bars FROM market_setup_stats WHERE symbol = 'XAUUSD' AND frame = '60m' ORDER BY setup`;
    // A signal that never fired on the series leaves no row.
    assert.ok(hourly.length >= 8, `${hourly.length} signals have a record`);
    for (const key of ["ma_cross_up", "macd_turn_up", "breakout_up"]) assert.ok(hourly.some((r) => r.setup === key), `${key} has a record`);
    assert.ok(hourly.every((r) => r.source_label === RESEARCH_LABEL && r.bars === count - 3 && r.horizon_bars === 8));
    assert.equal(hourly.find((r) => r.setup === "ma_cross_up")!.direction, "up");
    const table = await currentSetups("XAUUSD", FRAME_NOW);
    assert.deepEqual(table.frames.map((f) => f.frame), ["5m", "15m", "60m", "4h", "1d"]);
    assert.equal(table.frames.find((f) => f.frame === "4h")!.horizonLabel, "24 小时");
    assert.equal(table.frames.find((f) => f.frame === "1d")!.lastBar, new Date("2026-11-09T23:00:00Z").toISOString(), "a daily bar closes at 07:00 the morning after its date");
    // Read again on the Monday after, with nothing newer stored. A stretch of clock time holds no
    // bars at all across a weekend; the newest two hundred closed bars are still Tuesday's, and read the same.
    const monday = at("2026-11-16T08:00:00+08:00");
    for (const frame of ["5m", "15m", "60m", "4h", "1d"] as const) {
      assert.equal((await lastFrameBars("XAUUSD", frame, 200, monday)).length, 200, `${frame} reads its newest two hundred closed bars`);
    }
    const again = await currentSetups("XAUUSD", monday);
    const intraday = (read: typeof table) => read.frames.filter((f) => f.frame !== "1d").map((f) => f.signals.map((s) => [s.setup, s.status, s.barsSince]));
    assert.deepEqual(again.frames.map((f) => f.frame), ["5m", "15m", "60m", "4h", "1d"], "no frame drops out over a weekend");
    assert.deepEqual(intraday(again), intraday(table), "the same newest bars read the same at any hour");
    // The record names the series it was read off; the states are London spot's own bars either way.
    assert.equal(table.frames.find((f) => f.frame === "60m")!.source!.label, RESEARCH_LABEL);
    assert.equal(table.frames.find((f) => f.frame === "1d")!.source!.label, "伦敦金现（站内 K 线）");
    for (const frame of table.frames) {
      assert.equal(frame.signals.length, 12);
      assert.equal(new Set(frame.signals.map((s) => s.setup)).size, 12);
      // A state is either out, or new or holding with its age; a record is the nightly row of that key, when there is one.
      assert.ok(frame.signals.every((s) => (s.status === null ? s.barsSince === null && s.since === null : s.barsSince !== null && s.since !== null)));
      if (frame.frame === "60m") {
        for (const s of frame.signals) {
          const row = hourly.find((r) => r.setup === s.setup);
          assert.equal(s.stats?.samples ?? null, row?.samples ?? null, s.setup);
        }
      }
    }
    // Only London spot is read.
    assert.deepEqual(await currentSetups("GC", FRAME_NOW), { symbol: "GC", frames: [] });
  } finally {
    await sql`DELETE FROM market_candles WHERE source_name = ${mine}`;
    await sql`DELETE FROM market_research_bars WHERE source = ${RESEARCH_SOURCE}`;
    await sql`DELETE FROM market_setup_stats WHERE symbol = 'XAUUSD'`;
  }
});
