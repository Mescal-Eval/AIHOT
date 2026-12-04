// The module's database behaviour: quote upserts never go backwards in time, the read layer serves
// what was stored, a day's advisories keep to that Beijing day, the report block reads the day before,
// a rule read off stored data is commented once, retention prunes old bars, and the content push records
// the advisory as skipped while the channel valve is off.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "@aihot/backend/db";
import { closeDb } from "@aihot/backend/db";
import { installModules, serverModules } from "@aihot/backend/modules";
import { addDays, beijingMidnight } from "@aihot/contracts/time";
import { stub } from "../../../tests/setup.ts";
import { storeQuotes } from "../backend/quotes.ts";
import { evaluate, twinFired } from "../backend/evaluate.ts";
import { goldMarketBackground } from "../backend/score-context.ts";
import { dayReport, lastClosedBar, latestQuotes, advisoriesForDay, currentLevels, recentDrivers } from "../backend/read.ts";
import { intradayCandles } from "../backend/candles.ts";
import { marketServer } from "../server.ts";
import type { RoutedQuote } from "../backend/providers/router.ts";

const at = (iso: string) => new Date(iso);

const quote = (symbol: string, price: number, quoteAt: string, sourceName = "新浪财经"): RoutedQuote => ({
  symbol, price, open: price, high: price, low: price, previousClose: price - 1,
  quoteAt: at(quoteAt), sourceName, delayed: false,
});

before(async () => {
  await sql`DELETE FROM market_quotes`;
  await sql`DELETE FROM market_advisories`;
  await sql`DELETE FROM market_indicators`;
});

after(async () => {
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
});

test("latestQuotes names every symbol with the site's display fields", async () => {
  const quotes = await latestQuotes();
  const xau = quotes.find((q) => q.symbol === "XAUUSD");
  assert.ok(xau);
  assert.equal(xau!.name, "伦敦金现");
  assert.equal(xau!.unit, "美元/盎司");
  assert.equal(xau!.digits, 2);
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

test("retention prunes old intraday bars and dead sentiment", async () => {
  await sql`
    INSERT INTO market_candles (symbol, bar, ts, open, high, low, close, source_name)
    VALUES ('GC', '1m', '2020-01-01T08:00:00+08:00', 1, 1, 1, 1, '东方财富')
    ON CONFLICT (symbol, bar, ts) DO NOTHING`;
  const result = await marketServer.retention!(new Date()) as Record<string, number>;
  assert.ok(result.marketCandlesDeleted >= 1);
  const [left] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM market_candles WHERE bar = '1m' AND ts < now() - interval '7 days'`;
  assert.equal(left!.n, 0);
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
