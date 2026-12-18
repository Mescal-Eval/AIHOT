// Eastmoney's push2 endpoints: free, no key; realtime quotes and K-lines for every symbol the
// module follows (including London spot under secid 122.XAU). Prices arrive fixed-point, scaled
// by the symbol's f59 digit count (probed live: GC=1, AU=2, XAU=2, US10Y=4). K-line rows are
// "date,open,close,high,low,volume", Beijing time.
import { DEFAULT_UA, guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { addDays, beijingAt, beijingDate } from "@aihot/contracts/time";
import { BAR_KLT, FAST_SYMBOLS, symbolDef, type CandleBar } from "../symbols.ts";
import type { Candle, Quote } from "./types.ts";

const HEADERS = { "user-agent": DEFAULT_UA };
const QUOTE_FIELDS = "f43,f44,f45,f46,f57,f58,f59,f60,f86";

interface EastQuote {
  f43?: number; f44?: number; f45?: number; f46?: number; f57?: string; f58?: string; f59?: number; f60?: number; f86?: number;
}

function scale(v: number | undefined, digits: number | undefined): number | null {
  if (v === undefined || !Number.isFinite(v)) return null;
  return v / 10 ** (digits ?? 2);
}

export function quoteFromEastData(def: { key: string; name: string }, data: EastQuote): Quote | null {
  const digits = data.f59;
  const price = scale(data.f43, digits);
  if (price === null || price <= 0) return null;
  // The SHFE future's change is measured off the previous settlement (Sina's answer, the primary
  // source); Eastmoney's f60 is the previous close, a basis this site does not mix in.
  const previousClose = def.key === "AU0" ? null : scale(data.f60, digits);
  const open = scale(data.f46, digits);
  return {
    symbol: def.key, price,
    open: open !== null && open > 0 ? open : null,
    high: scale(data.f44, digits), low: scale(data.f45, digits),
    previousClose,
    quoteAt: data.f86 ? new Date(data.f86 * 1000) : new Date(),
    sourceName: "东方财富",
  };
}

/** Fetches the given symbols in parallel, one request each (default: the fast group, minus the equities). */
export async function fetchEastQuotes(defs: ReadonlyArray<{ key: string; name: string; eastSecid?: string }> = FAST_SYMBOLS): Promise<Quote[]> {
  const results = await Promise.allSettled(defs.filter((s) => s.eastSecid).map(async (s): Promise<Quote | null> => {
    const res = requireOk(await guardedFetch(
      `https://push2.eastmoney.com/api/qt/stock/get?secid=${s.eastSecid}&fields=${QUOTE_FIELDS}`,
      { headers: HEADERS, timeoutMs: 10_000, route: "direct", maxBytes: 64 * 1024 },
    ), "east quote");
    const body = JSON.parse(res.text()) as { data?: EastQuote | null };
    return body.data ? quoteFromEastData(s, body.data) : null;
  }));
  return results.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []));
}

/** One symbol (the router's fallback path). */
export async function fetchEastQuote(symbol: string): Promise<Quote | null> {
  const def = symbolDef(symbol);
  if (!def?.eastSecid) return null;
  const res = requireOk(await guardedFetch(
    `https://push2.eastmoney.com/api/qt/stock/get?secid=${def.eastSecid}&fields=${QUOTE_FIELDS}`,
    { headers: HEADERS, timeoutMs: 10_000, route: "direct", maxBytes: 64 * 1024 },
  ), "east quote");
  const body = JSON.parse(res.text()) as { data?: EastQuote | null };
  return body.data ? quoteFromEastData(def, body.data) : null;
}

/** An ETF's shares outstanding (f84), for the daily flow snapshot; null when Eastmoney has none. */
export async function fetchEastShares(symbol: string): Promise<number | null> {
  const def = symbolDef(symbol);
  if (!def?.eastSecid) return null;
  const res = requireOk(await guardedFetch(
    `https://push2.eastmoney.com/api/qt/stock/get?secid=${def.eastSecid}&fields=f57,f84`,
    { headers: HEADERS, timeoutMs: 10_000, route: "direct", maxBytes: 16 * 1024 },
  ), "east shares");
  const body = JSON.parse(res.text()) as { data?: { f84?: number } | null };
  const shares = body.data?.f84;
  return shares !== undefined && Number.isFinite(shares) && shares > 0 ? shares : null;
}

/** The pure kline-row parser the fetcher shares (fixed-point scaled, Beijing wall-clock). Testable. */
export function candlesFromEastKlines(symbol: string, bar: CandleBar, rows: string[]): Candle[] {
  const out: Candle[] = [];
  for (const row of rows) {
    const parts = row.split(",");
    if (parts.length < 5) continue;
    // Daily rows carry a date, intraday rows "YYYY-MM-DD HH:mm"; both are Beijing wall-clock.
    const date = parts[0]!.slice(0, 10);
    const time = parts[0]!.includes(":") ? parts[0]!.slice(11, 16) : "00:00";
    const ts = beijingAt(date, time);
    const open = Number(parts[1]); const close = Number(parts[2]);
    const high = Number(parts[3]); const low = Number(parts[4]);
    if (![ts.getTime(), open, close, high, low].every(Number.isFinite)) continue;
    const volume = parts.length > 5 && Number.isFinite(Number(parts[5])) ? Number(parts[5]) : null;
    out.push({ symbol, bar, ts, open, high, low, close, volume, sourceName: "东方财富" });
  }
  return out;
}

/** Daily and intraday K-lines; `lmt` capped so a backfill pages with fewer, bigger asks. `end` names the day a page stops at. */
export async function fetchEastCandles(symbol: string, bar: CandleBar, limit: number, end = "20500101"): Promise<Candle[]> {
  const def = symbolDef(symbol);
  if (!def?.eastSecid) return [];
  const res = requireOk(await guardedFetch(
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${def.eastSecid}&klt=${BAR_KLT[bar]}&fqt=0`
    + `&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&end=${end}&lmt=${Math.min(Math.max(limit, 1), 1000)}`,
    { headers: HEADERS, timeoutMs: 20_000, route: "direct", maxBytes: 1024 * 1024 },
  ), "east kline");
  const body = JSON.parse(res.text()) as { data?: { klines?: string[] } | null };
  return candlesFromEastKlines(symbol, bar, body.data?.klines ?? []);
}

/**
 * A quote read off the K-line host, for a symbol the quote host refused (2026-12-17: push2 closed
 * every connection for a day while push2his kept answering). The price is the newest minute bar's
 * close, and that bar's minute is the only evidence of when it was made. The day's open, high, low
 * and the previous close come from the day's K-line row when it answers; the day is the session the
 * minute lies in, 07:00 to 06:15 the next morning.
 */
export function quoteFromEastBars(symbol: string, minute: Candle, days: readonly Candle[]): Quote {
  const day = minute.ts.getTime() < beijingAt(beijingDate(minute.ts), "07:00").getTime() ? addDays(beijingDate(minute.ts), -1) : beijingDate(minute.ts);
  const at = days.findIndex((d) => beijingDate(d.ts) === day);
  const today = at >= 0 ? days[at]! : null;
  return {
    symbol, price: minute.close,
    open: today?.open ?? null, high: today?.high ?? null, low: today?.low ?? null,
    // The SHFE future's change is measured off the previous settlement; a K-line row only knows the previous close.
    previousClose: at > 0 && symbol !== "AU0" ? days[at - 1]!.close : null,
    quoteAt: minute.ts, sourceName: "东方财富",
  };
}

/** The K-line host's quote for one symbol; null when its newest minute bar does not answer. */
export async function fetchEastBarQuote(symbol: string): Promise<Quote | null> {
  // The chart endpoint answers with more rows than the limit asks for (a whole session of minute
  // bars): the newest is the last.
  const [minutes, days] = await Promise.all([fetchEastCandles(symbol, "1m", 1), fetchEastCandles(symbol, "1d", 2).catch(() => [])]);
  const minute = minutes.at(-1);
  if (!minute || !(minute.close > 0)) return null;
  return quoteFromEastBars(symbol, minute, days);
}
