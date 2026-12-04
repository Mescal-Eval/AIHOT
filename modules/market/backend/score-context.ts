// The trusted market background the module hands the engine's score step (ServerModule.scoreContext):
// what gold and silver are doing right now, so a one-line flash ("跌破 44") is scored on its real move
// even when it never states the size of the fall. On a quiet tape it returns null and the article is
// scored exactly as before — the background must separate big moves from small ones, not lift both.
import { sql } from "@aihot/backend/db";
import { beijingDate } from "@aihot/contracts/time";
import { dailyCandles } from "./candles.ts";
import { keyLevels } from "./levels.ts";
import { symbolDef } from "./symbols.ts";

/** Below this |day change|, and with no key level crossed since the previous close, a tape is quiet. */
const QUIET_PERCENT = 1;
/** A "level" this close to the previous close (in %) is the tape's own edge, not a line to cross. */
const NEAR_PREVIOUS_PERCENT = 0.25;
/** Past daily moves the "biggest tenth" comparison reads, as the scoring prompt's own window. */
const WINDOW = 120;

/** One metal's clause, or null on a quiet tape. */
async function metalClause(key: string, now: Date): Promise<string | null> {
  const def = symbolDef(key)!;
  const [quote] = await sql<{ price: number; previous_close: number | null; change_percent: number | null }[]>`
    SELECT price, previous_close, change_percent FROM market_quotes WHERE symbol = ${key}`;
  if (!quote || quote.previous_close === null || quote.previous_close <= 0) return null;
  const percent = quote.change_percent ?? ((quote.price / quote.previous_close - 1) * 100);
  const bars = await dailyCandles(key);
  const levels = keyLevels(key, beijingDate(now.toISOString()), bars, def.roundStep);
  // A key level crossed between the previous close and now is an event even under one percent — but
  // a level sitting on the previous close is crossed by every quote, so it is not an event at all.
  const crossed = levels
    ? [...levels.resistance, ...levels.support].find((l) =>
        Math.abs(l.price / quote.previous_close! - 1) * 100 >= NEAR_PREVIOUS_PERCENT
        && ((quote.previous_close! < l.price && quote.price >= l.price) || (quote.previous_close! > l.price && quote.price <= l.price)))
    : null;
  if (Math.abs(percent) < QUIET_PERCENT && !crossed) return null;

  // Where the move sits among the recent daily ones ("最大的一成" mirrors the scoring prompt's words).
  const closes = bars.map((b) => b.close);
  const moves: number[] = [];
  for (let i = Math.max(1, closes.length - WINDOW); i < closes.length; i++) moves.push(Math.abs((closes[i]! / closes[i - 1]! - 1) * 100));
  moves.sort((a, b) => a - b);
  const decile = moves.length >= 20 && Math.abs(percent) >= moves[Math.floor((moves.length - 1) * 0.9)]!;

  const parts = [`${def.name}较昨收 ${percent > 0 ? "+" : ""}${percent.toFixed(2)}%`];
  if (crossed) parts.push(`盘中${quote.price >= crossed.price ? "站上" : "跌破"}${crossed.kind} ${crossed.price.toFixed(2)}`);
  if (decile) parts.push("幅度进入近 120 个交易日单日波动最大的一成");
  return parts.join("，");
}

export async function goldMarketBackground(now = new Date()): Promise<string | null> {
  const clauses = (await Promise.all([metalClause("XAUUSD", now), metalClause("XAGUSD", now)])).filter((c) => c !== null);
  return clauses.length ? `${clauses.join("；")}。` : null;
}
