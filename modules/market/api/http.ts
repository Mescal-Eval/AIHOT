// The module's public API: /api/v1/market/* and /feed/market.xml. Read-only, anonymous; every
// answer goes through the engine's ETag/Cache-Control helpers with the same limits as the v1 news
// endpoints (max-age + stale-while-revalidate ≤ 360), and only the read layer touches the tables.
import type { FastifyInstance } from "fastify";
import { enumParam, intParam, publicHandler, sendV1 } from "@aihot/api/routes/v1";
import { QueryError, sendTextWithEtag, applyPublicHeaders, strictQuery } from "@aihot/api/http/respond";
import { marketFeed } from "../backend/feed.ts";
import { intervalCandles, API_INTERVALS, type ApiInterval } from "../backend/candles.ts";
import { macroSnapshot } from "../backend/macro.ts";
import { articleImpact, currentLevels, dayReport, latestFrames, latestQuotes, latestStance, latestTape, recentAdvisories, recentDrivers, signalPerformance } from "../backend/read.ts";
import { currentSetups } from "../backend/setups.ts";
import { tapeTimeline } from "../backend/tape.ts";
import { SYMBOLS, symbolDef } from "../backend/symbols.ts";

const CC = {
  quotes: "public, max-age=15, s-maxage=45, must-revalidate",
  candles: "public, max-age=30, s-maxage=60, must-revalidate",
  levels: "public, max-age=300, s-maxage=300, must-revalidate",
  advisories: "public, max-age=60, s-maxage=60, must-revalidate",
  // The direction background moves with the daily bar; the tape reading beside it changes by the minute.
  stance: "public, max-age=30, s-maxage=60, must-revalidate",
  // A signal's state changes when a bar closes; the record under it changes once a night.
  setups: "public, max-age=60, s-maxage=300, must-revalidate",
  daily: "public, max-age=300, s-maxage=300, must-revalidate",
};

function symbolParam(value: string | undefined, fallback: string): string {
  const key = value ?? fallback;
  if (!symbolDef(key)) throw new QueryError(`symbol must be one of: ${SYMBOLS.map((s) => s.key).join(", ")}.`);
  return key;
}

function barParam(value: string | undefined): ApiInterval {
  return enumParam(value, "interval", API_INTERVALS, "1m");
}

export function registerMarketRoutes(app: FastifyInstance): void {
  app.get("/api/v1/market/quotes", publicHandler(async (req, reply) => {
    strictQuery(req, []);
    const quotes = await latestQuotes();
    // The ETag stands for the quotes, not the answer's asOf, so an unchanged table answers 304.
    return sendV1(req, reply, { quotes, asOf: new Date() }, { etagPrefix: "market-quotes", cacheControl: CC.quotes, etagOf: { quotes } });
  }));

  app.get("/api/v1/market/candles", publicHandler(async (req, reply) => {
    const q = strictQuery(req, ["symbol", "interval", "limit"]);
    const symbol = symbolParam(q.symbol, "XAUUSD");
    const interval = barParam(q.interval);
    const limit = intParam(q.limit, "limit", 10, 1000, 240);
    // Every offered interval carries its full OHLCV; the chart draws candlesticks from it.
    const candles = (await intervalCandles(symbol, interval, limit))
      .map((c) => ({ ts: c.ts.toISOString(), open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
    return sendV1(req, reply, { symbol, interval, candles }, { etagPrefix: `market-candles-${symbol}-${interval}`, cacheControl: CC.candles, etagOf: { symbol, interval, candles } });
  }));

  app.get("/api/v1/market/levels", publicHandler(async (req, reply) => {
    const q = strictQuery(req, ["symbol"]);
    const symbol = symbolParam(q.symbol, "XAUUSD");
    const found = await currentLevels(symbol);
    return sendV1(req, reply, { symbol, day: found.day, levels: found.levels, metrics: found.metrics },
      { etagPrefix: `market-levels-${symbol}`, cacheControl: CC.levels, etagOf: { symbol, day: found.day, levels: found.levels, metrics: found.metrics } });
  }));

  app.get("/api/v1/market/advisories", publicHandler(async (req, reply) => {
    const q = strictQuery(req, ["limit", "since", "symbol"]);
    const limit = intParam(q.limit, "limit", 1, 100, 30);
    const since = q.since ? new Date(q.since) : undefined;
    if (q.since && Number.isNaN(since!.getTime())) throw new QueryError("since must be an ISO 8601 timestamp.");
    const symbol = q.symbol ? symbolParam(q.symbol, q.symbol) : undefined;
    const advisories = await recentAdvisories(limit, symbol, since);
    return sendV1(req, reply, { advisories }, { etagPrefix: "market-advisories", cacheControl: CC.advisories, etagOf: { advisories } });
  }));

  app.get("/api/v1/market/drivers", publicHandler(async (req, reply) => {
    const q = strictQuery(req, ["hours"]);
    const hours = intParam(q.hours, "hours", 1, 168, 24);
    const drivers = await recentDrivers(hours);
    return sendV1(req, reply, { hours, drivers }, { etagPrefix: "market-drivers", cacheControl: CC.advisories, etagOf: { drivers } });
  }));

  app.get("/api/v1/market/performance", publicHandler(async (req, reply) => {
    const q = strictQuery(req, ["days"]);
    const days = intParam(q.days, "days", 7, 180, 30);
    const performance = await signalPerformance(days);
    return sendV1(req, reply, performance, { etagPrefix: `market-perf-${days}`, cacheControl: CC.advisories, etagOf: { performance } });
  }));

  // What gold did after one selected report (the article page's panel); `impact` is null for an
  // article the module has not classified, so the panel stays away.
  app.get("/api/v1/market/impact", publicHandler(async (req, reply) => {
    const q = strictQuery(req, ["article"]);
    const article = String(q.article ?? "");
    if (!/^[A-Za-z0-9]{8,64}$/.test(article)) throw new QueryError("article must be an article id.");
    const impact = await articleImpact(article);
    return sendV1(req, reply, { article, impact }, { etagPrefix: `market-impact-${article}`, cacheControl: CC.advisories, etagOf: { impact } });
  }));

  app.get("/api/v1/market/macro", publicHandler(async (req, reply) => {
    strictQuery(req, []);
    const macro = await macroSnapshot();
    return sendV1(req, reply, macro, { etagPrefix: "market-macro", cacheControl: CC.levels, etagOf: { macro } });
  }));

  // The day's direction background, the tape's latest reading: what the last half hour did, and the
  // same reading on every longer time frame (`frames`). `tape` is null before the first reading, and
  // for every symbol but London spot; `frames` holds only the frames with a record long enough.
  app.get("/api/v1/market/stance", publicHandler(async (req, reply) => {
    const q = strictQuery(req, ["symbol"]);
    const symbol = symbolParam(q.symbol, "XAUUSD");
    const [stance, tape, timeline, frames] = await Promise.all([latestStance(symbol), latestTape(symbol), tapeTimeline(symbol), latestFrames(symbol)]);
    return sendV1(req, reply, { symbol, stance, tape, timeline, frames }, { etagPrefix: `market-stance-${symbol}`, cacheControl: CC.stance, etagOf: { symbol, stance, tape, timeline, frames } });
  }));

  // The classic signals on every time frame: their state now, and what each has been worth.
  app.get("/api/v1/market/setups", publicHandler(async (req, reply) => {
    const q = strictQuery(req, ["symbol"]);
    const symbol = symbolParam(q.symbol, "XAUUSD");
    const setups = await currentSetups(symbol);
    return sendV1(req, reply, setups, { etagPrefix: `market-setups-${symbol}`, cacheControl: CC.setups, etagOf: { setups } });
  }));

  // The daily report's market block: the day before's bars, signals and news read, the day's levels
  // and stance, and the macro events still ahead when the paper was set.
  app.get("/api/v1/market/daily/:date", publicHandler(async (req, reply) => {
    const date = String((req.params as Record<string, string>).date ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new QueryError("date must be YYYY-MM-DD.");
    const report = await dayReport(date);
    return sendV1(req, reply, report, { etagPrefix: `market-daily-${date}`, cacheControl: CC.daily, etagOf: { report } });
  }));

  app.get("/feed/market.xml", publicHandler(async (req, reply) => {
    strictQuery(req, []);
    applyPublicHeaders(reply);
    return sendTextWithEtag(req, reply, await marketFeed(30), { etagPrefix: "feed-market", cacheControl: CC.advisories, contentType: "application/rss+xml; charset=utf-8" });
  }));
}
