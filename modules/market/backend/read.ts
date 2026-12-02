// The module's public read layer: the API routes, the RSS, the Agent answers and the page all read
// through these functions and nowhere else, like publication/ does for the news side.
import { sql } from "@aihot/backend/db";
import { addDays, beijingMidnight } from "@aihot/contracts/time";
import { dailyCandles, intradayCandles } from "./candles.ts";
import { keyLevels, type LevelSet } from "./levels.ts";
import { stanceZh, type StanceWord } from "./stance.ts";
import { symbolDef } from "./symbols.ts";

export interface QuoteRow {
  symbol: string;
  name: string;
  unit: string;
  digits: number;
  role: string;
  price: number;
  open: number | null;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  changePercent: number | null;
  quoteAt: Date;
  fetchedAt: Date;
  sourceName: string;
  delayed: boolean;
}

export async function latestQuotes(): Promise<QuoteRow[]> {
  const rows = await sql<Record<string, unknown>[]>`
    SELECT * FROM market_quotes ORDER BY symbol`;
  return rows.map((r) => {
    const def = symbolDef(String(r.symbol));
    return {
      symbol: String(r.symbol),
      name: def?.name ?? String(r.symbol),
      unit: def?.unit ?? "",
      digits: def?.digits ?? 2,
      role: def?.role ?? "driver",
      price: Number(r.price),
      open: r.open === null ? null : Number(r.open),
      high: r.high === null ? null : Number(r.high),
      low: r.low === null ? null : Number(r.low),
      previousClose: r.previous_close === null ? null : Number(r.previous_close),
      changePercent: r.change_percent === null ? null : Number(r.change_percent),
      quoteAt: r.quote_at as Date,
      fetchedAt: r.fetched_at as Date,
      sourceName: String(r.source_name),
      delayed: Boolean(r.delayed),
    };
  });
}

export interface StoredLevel {
  price: number;
  kind: string;
  weight: number;
}

export async function storedLevels(symbol: string): Promise<{ levels: LevelSet | null; metrics: Record<string, unknown> | null; day: string | null }> {
  const [row] = await sql<{ day: string; metrics: Record<string, unknown>; levels: LevelSet }[]>`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, metrics, levels FROM market_indicators
    WHERE symbol = ${symbol} ORDER BY day DESC LIMIT 1`;
  if (!row) return { levels: null, metrics: null, day: null };
  return { levels: row.levels, metrics: row.metrics, day: row.day };
}

/** Key levels as they stand now: today's snapshot, or freshly computed when none is stored. */
export async function currentLevels(symbol: string): Promise<{ levels: LevelSet | null; metrics: Record<string, unknown> | null; day: string | null }> {
  const def = symbolDef(symbol);
  if (!def) return { levels: null, metrics: null, day: null };
  const stored = await storedLevels(symbol);
  if (stored.levels) return stored;
  const bars = await dailyCandles(symbol);
  const levels = keyLevels(symbol, new Date().toISOString().slice(0, 10), bars, def.roundStep);
  return { levels, metrics: stored.metrics, day: levels?.day ?? null };
}

export interface AdvisoryRow {
  id: number;
  symbol: string;
  rule: string;
  direction: "up" | "down" | "neutral";
  strength: number;
  price: number;
  level: number | null;
  title: string;
  body: string;
  comment: string | null;
  occurredAt: Date;
}

export async function recentAdvisories(limit = 50, symbol?: string, since?: Date): Promise<AdvisoryRow[]> {
  const rows = await sql<Record<string, unknown>[]>`
    SELECT id, symbol, rule, direction, strength, price, level, title, body, comment, occurred_at
    FROM market_advisories
    WHERE (${symbol ?? null}::text IS NULL OR symbol = ${symbol ?? null})
      AND (${since ?? null}::timestamptz IS NULL OR occurred_at > ${since ?? null})
    ORDER BY occurred_at DESC LIMIT ${limit}`;
  return rows.map((r) => ({
    id: Number(r.id), symbol: String(r.symbol), rule: String(r.rule),
    direction: r.direction as AdvisoryRow["direction"], strength: Number(r.strength),
    price: Number(r.price), level: r.level === null ? null : Number(r.level),
    title: String(r.title), body: String(r.body), comment: r.comment === null ? null : String(r.comment),
    occurredAt: r.occurred_at as Date,
  }));
}

/** The advisories of one Beijing calendar day (the daily report's window). */
export async function advisoriesForDay(symbol: string, day: string): Promise<AdvisoryRow[]> {
  const start = beijingMidnight(day);
  const end = beijingMidnight(addDays(day, 1));
  const rows = await sql<Record<string, unknown>[]>`
    SELECT id, symbol, rule, direction, strength, price, level, title, body, comment, occurred_at
    FROM market_advisories
    WHERE symbol = ${symbol}
      AND occurred_at >= ${start}::timestamptz
      AND occurred_at < ${end}::timestamptz
    ORDER BY occurred_at`;
  return rows.map((r) => ({
    id: Number(r.id), symbol: String(r.symbol), rule: String(r.rule),
    direction: r.direction as AdvisoryRow["direction"], strength: Number(r.strength),
    price: Number(r.price), level: r.level === null ? null : Number(r.level),
    title: String(r.title), body: String(r.body), comment: r.comment === null ? null : String(r.comment),
    occurredAt: r.occurred_at as Date,
  }));
}

/** The stored snapshot of one day (indicators + levels), or null. */
export async function storedDaySnapshot(symbol: string, day: string): Promise<{ day: string; metrics: Record<string, unknown>; levels: unknown } | null> {
  const [row] = await sql<{ day: string; metrics: Record<string, unknown>; levels: unknown }[]>`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, metrics, levels FROM market_indicators
    WHERE symbol = ${symbol} AND day = ${day}`;
  return row ?? null;
}

/** The stance stored for one day, or null. */
export async function storedDayStance(symbol: string, day: string): Promise<Record<string, unknown> | null> {
  const [row] = await sql<Record<string, unknown>[]>`
    SELECT symbol, to_char(day, 'YYYY-MM-DD') AS day, stance, technical, sentiment, reasons
    FROM market_stance WHERE symbol = ${symbol} AND day = ${day}`;
  return row ?? null;
}

export interface StanceRow {
  symbol: string;
  day: string;
  stance: StanceWord;
  stanceLabel: string;
  technical: number;
  sentiment: number;
  reasons: string[];
}

export async function latestStance(symbol: string): Promise<StanceRow | null> {
  const [row] = await sql<{ symbol: string; day: string; stance: StanceWord; technical: number; sentiment: number; reasons: string[] }[]>`
    SELECT symbol, to_char(day, 'YYYY-MM-DD') AS day, stance, technical, sentiment, reasons
    FROM market_stance WHERE symbol = ${symbol} ORDER BY day DESC LIMIT 1`;
  if (!row) return null;
  return { ...row, stanceLabel: stanceZh(row.stance) };
}

export { intradayCandles, dailyCandles };
export type { LevelSet };
