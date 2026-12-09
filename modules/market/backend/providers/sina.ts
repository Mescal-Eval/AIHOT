// Sina's quote page endpoints (hq.sinajs.cn): free, no key, seconds-fresh. They require a
// finance.sina.com.cn Referer and answer in GBK; fields are comma-separated inside JS variables.
// Families: hf_ (foreign futures), DINIW (dollar index), fx_ (FX), nf_ (SHFE futures), gds_ (SGE
// spot), rt_hk… (Hong Kong stocks), bare sh/sz codes (A-share stocks and ETFs).
// Non-public page endpoints without an SLA — the router treats every failure as a fallthrough.
import { DEFAULT_UA, guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { beijingAt } from "@aihot/contracts/time";
import { SYMBOLS, symbolDef } from "../symbols.ts";
import type { Quote } from "./types.ts";

const HEADERS = { referer: "https://finance.sina.com.cn", "user-agent": DEFAULT_UA };
const HOST = "https://hq.sinajs.cn/list=";

/** `var hq_str_hf_XAU="…";` lines → keyed values. */
function parseAssignments(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const m of text.matchAll(/hq_str_([\w]+)="([^"]*)"/g)) {
    if (m[2]) out[m[1]!] = m[2]!.split(",");
  }
  return out;
}

function num(v: string | undefined): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

function instant(date: string | undefined, time: string | undefined): Date {
  // hf_ times carry seconds ("14:21:00"); beijingAt takes "HH:mm".
  return date && time ? beijingAt(date, time.slice(0, 5)) : new Date(NaN);
}

/** Sina's hf_ futures layout: 0 price, 4 high, 5 low, 7 previous settle, 8 open, 6 time, 12 date. */
function fromHf(symbol: string, f: string[]): Quote | null {
  const price = Number(f[0]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const at = instant(f[12], f[6]);
  return {
    symbol, price,
    open: num(f[8]), high: num(f[4]), low: num(f[5]),
    previousClose: num(f[7]),
    quoteAt: Number.isNaN(at.getTime()) ? new Date() : at,
    sourceName: "新浪财经",
  };
}

/** DINIW (dollar index): 0 time, 3 previous close, 5 open, 6 high, 7 low, 8 price, 10 date. */
function fromDiniw(symbol: string, f: string[]): Quote | null {
  const price = Number(f[8]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const at = instant(f[10], f[0]);
  return {
    symbol, price,
    open: num(f[5]), high: num(f[6]), low: num(f[7]),
    previousClose: num(f[3]),
    quoteAt: Number.isNaN(at.getTime()) ? new Date() : at,
    sourceName: "新浪财经",
  };
}

/** fx_s… (FX): 0 time, 3 previous close, 5 open, 6 high, 7 low, 8 price, a date near the end. */
function fromFx(symbol: string, f: string[]): Quote | null {
  const price = Number(f[8]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const at = instant(f.find((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)), f[0]);
  return {
    symbol, price,
    open: num(f[5]), high: num(f[6]), low: num(f[7]),
    previousClose: num(f[3]),
    quoteAt: Number.isNaN(at.getTime()) ? new Date() : at,
    sourceName: "新浪财经",
  };
}

/** SHFE futures (nf_…): 0 name, 1 clock HHMMSS, 2 open, 3 high, 4 low, 5 is not a previous close, 8 price, 10 the previous settlement (the basis COMEX uses too). */
function fromNf(symbol: string, f: string[]): Quote | null {
  const price = num(f[8]);
  if (price === null) return null;
  const day = f.find((v) => /^\d{4}-\d{2}-\d{2}$/.test(v));
  const clock = (f[1] ?? "").padStart(6, "0");
  const at = day && /^\d{6}$/.test(clock) ? beijingAt(day, `${clock.slice(0, 2)}:${clock.slice(2, 4)}`) : new Date(NaN);
  return {
    symbol, price,
    open: num(f[2]), high: num(f[3]), low: num(f[4]),
    previousClose: num(f[10]),
    quoteAt: Number.isNaN(at.getTime()) ? new Date() : at,
    sourceName: "新浪财经",
  };
}

/** SGE spot (gds_…): 0 price, 4 high, 5 low, 6 clock, 7 previous close, 8 open, a date near the end. */
function fromGds(symbol: string, f: string[]): Quote | null {
  const price = num(f[0]);
  if (price === null) return null;
  const day = f.find((v) => /^\d{4}-\d{2}-\d{2}$/.test(v));
  const clock = f[6] ?? "";
  const at = day && /^\d{2}:\d{2}/.test(clock) ? beijingAt(day, clock.slice(0, 5)) : new Date(NaN);
  return {
    symbol, price,
    open: num(f[8]), high: num(f[4]), low: num(f[5]),
    previousClose: num(f[7]),
    quoteAt: Number.isNaN(at.getTime()) ? new Date() : at,
    sourceName: "新浪财经",
  };
}

/** Hong Kong stocks (rt_hk…): 0/1 the English and Chinese names, 2 open, 3 previous close, 4 high, 5 low, 6 price, the date written with slashes. */
function fromHkStock(symbol: string, f: string[]): Quote | null {
  const price = num(f[6]);
  if (price === null) return null;
  const dayIndex = f.findIndex((v) => /^\d{4}\/\d{2}\/\d{2}$/.test(v));
  const at = dayIndex >= 0 ? beijingAt(f[dayIndex]!.replace(/\//g, "-"), (f[dayIndex + 1] ?? "").slice(0, 5)) : new Date(NaN);
  return {
    symbol, price,
    open: num(f[2]), high: num(f[4]), low: num(f[5]),
    previousClose: num(f[3]),
    quoteAt: Number.isNaN(at.getTime()) ? new Date() : at,
    sourceName: "新浪财经",
  };
}

/** A-share stocks and ETFs (bare sh/sz codes): 0 name, 1 open, 2 previous close, 3 price, 4 high, 5 low, then the book and a trailing date and clock. */
function fromAshare(symbol: string, f: string[]): Quote | null {
  const price = num(f[3]);
  if (price === null) return null;
  const dayIndex = f.findIndex((v) => /^\d{4}-\d{2}-\d{2}$/.test(v));
  const at = dayIndex >= 0 ? beijingAt(f[dayIndex]!, (f[dayIndex + 1] ?? "").slice(0, 5)) : new Date(NaN);
  return {
    symbol, price,
    open: num(f[1]), high: num(f[4]), low: num(f[5]),
    previousClose: num(f[2]),
    quoteAt: Number.isNaN(at.getTime()) ? new Date() : at,
    sourceName: "新浪财经",
  };
}

/** The quote a symbol's first answering code carries; the code prefix names the family. */
function quoteFor(symbol: string, codes: ReadonlyArray<string>, assignments: Record<string, string[]>): Quote | null {
  for (const code of codes) {
    const f = assignments[code];
    if (!f?.length) continue;
    const q = code.startsWith("hf_") ? fromHf(symbol, f)
      : code === "DINIW" ? fromDiniw(symbol, f)
      : code.startsWith("fx_") ? fromFx(symbol, f)
      : code.startsWith("nf_") ? fromNf(symbol, f)
      : code.startsWith("gds_") ? fromGds(symbol, f)
      : code.startsWith("rt_hk") ? fromHkStock(symbol, f)
      : fromAshare(symbol, f);
    if (q) return q;
  }
  return null;
}

/** The pure parser the fetchers share: decoded text + the wanted symbols → quotes. Testable. */
export function quotesFromSinaText(wanted: ReadonlyArray<{ key: string; sinaCodes?: string[] }>, text: string): Quote[] {
  const assignments = parseAssignments(text);
  const quotes: Quote[] = [];
  for (const s of wanted) {
    const q = quoteFor(s.key, s.sinaCodes ?? [], assignments);
    if (q) quotes.push(q);
  }
  return quotes;
}

/** Fetches the wanted symbols from Sina in one request (default: everything it carries). */
export async function fetchSinaQuotes(wanted: ReadonlyArray<{ key: string; sinaCodes?: string[] }> = SYMBOLS.filter((s) => s.sinaCodes?.length)): Promise<Quote[]> {
  const codes = wanted.flatMap((s) => s.sinaCodes ?? []);
  if (!codes.length) return [];
  const res = requireOk(await guardedFetch(`${HOST}${codes.join(",")}`, { headers: HEADERS, timeoutMs: 10_000, route: "direct", maxBytes: 256 * 1024 }), "sina quotes");
  // The endpoint answers in GBK regardless of Accept-Language.
  return quotesFromSinaText(wanted, new TextDecoder("gbk").decode(res.body));
}

/** One symbol only. */
export async function fetchSinaQuote(symbol: string): Promise<Quote | null> {
  const def = symbolDef(symbol);
  if (!def?.sinaCodes?.length) return null;
  const res = requireOk(await guardedFetch(`${HOST}${def.sinaCodes.join(",")}`, { headers: HEADERS, timeoutMs: 10_000, route: "direct", maxBytes: 64 * 1024 }), "sina quote");
  return quoteFor(symbol, def.sinaCodes, parseAssignments(new TextDecoder("gbk").decode(res.body)));
}
