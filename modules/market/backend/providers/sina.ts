// Sina's quote page endpoints (hq.sinajs.cn): free, no key, seconds-fresh. They require a
// finance.sina.com.cn Referer and answer in GBK; fields are comma-separated inside JS variables.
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

/** The pure parser the fetchers share: decoded text + the wanted symbols → quotes. Testable. */
export function quotesFromSinaText(wanted: ReadonlyArray<{ key: string; sinaCodes?: string[] }>, text: string): Quote[] {
  const assignments = parseAssignments(text);
  const quotes: Quote[] = [];
  for (const s of wanted) {
    for (const code of s.sinaCodes ?? []) {
      const f = assignments[code];
      if (!f?.length) continue;
      const q = code.startsWith("hf_") ? fromHf(s.key, f) : code === "DINIW" ? fromDiniw(s.key, f) : code.startsWith("fx_") ? fromFx(s.key, f) : null;
      if (q) quotes.push(q);
    }
  }
  return quotes;
}

/** Fetches every symbol the site reads from Sina in one request. */
export async function fetchSinaQuotes(): Promise<Quote[]> {
  const wanted = SYMBOLS.filter((s) => s.sinaCodes?.length);
  const codes = wanted.flatMap((s) => s.sinaCodes!);
  if (!codes.length) return [];
  const res = requireOk(await guardedFetch(`${HOST}${codes.join(",")}`, { headers: HEADERS, timeoutMs: 10_000, route: "direct", maxBytes: 256 * 1024 }), "sina quotes");
  // The endpoint answers in GBK regardless of Accept-Language.
  return quotesFromSinaText(wanted, new TextDecoder("gbk").decode(res.body));
}

/** One symbol only (the router's per-symbol fallback path). */
export async function fetchSinaQuote(symbol: string): Promise<Quote | null> {
  const def = symbolDef(symbol);
  if (!def?.sinaCodes?.length) return null;
  const res = requireOk(await guardedFetch(`${HOST}${def.sinaCodes.join(",")}`, { headers: HEADERS, timeoutMs: 10_000, route: "direct", maxBytes: 64 * 1024 }), "sina quote");
  const assignments = parseAssignments(new TextDecoder("gbk").decode(res.body));
  for (const code of def.sinaCodes) {
    const f = assignments[code];
    if (!f?.length) continue;
    const q = code.startsWith("hf_") ? fromHf(symbol, f) : code === "DINIW" ? fromDiniw(symbol, f) : code.startsWith("fx_") ? fromFx(symbol, f) : null;
    if (q) return q;
  }
  return null;
}
