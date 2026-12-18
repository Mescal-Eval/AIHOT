// Per-symbol source chains. Paid (when configured) answers first for XAU/USD and calibrates the
// free feeds; Sina is the fast free path, Eastmoney the fallback that also covers every symbol —
// its quote host first, its K-line host for whatever the quote host refuses.
import { fetchPaidQuote } from "./paid.ts";
import { fetchSinaQuotes } from "./sina.ts";
import { fetchEastBarQuote, fetchEastQuotes } from "./eastmoney.ts";
import { paidPollSeconds } from "../config.ts";
import { EQUITY_SYMBOLS, FAST_SYMBOLS, SINA_FAST, symbolDef } from "../symbols.ts";
import type { Quote } from "./types.ts";

export interface RoutedQuote extends Quote {
  /** true: the value is late (the market may be closed, or every fresh source failed). */
  delayed: boolean;
}

/** A free quote is "stale" when its own source time stopped advancing this long. */
const FRESH_MS = 2 * 60_000;

function withDelay(q: Quote, now: number): RoutedQuote {
  return { ...q, delayed: now - q.quoteAt.getTime() > FRESH_MS };
}

/** Newest fetched paid answer (any process), for calibrating the free feeds. */
interface Anchor {
  price: number;
  quoteAt: Date;
}
let anchor: Anchor | null = null;

function recordAnchor(q: Quote) {
  anchor = { price: q.price, quoteAt: q.quoteAt };
}

/** A free XAU quote off by more than this from the paid anchor is treated as broken and dropped. */
const CALIBRATION_TOLERANCE = 0.01;

function calibrate(q: Quote): Quote | null {
  if (q.symbol !== "XAUUSD" || !anchor) return q;
  if (Date.now() - anchor.quoteAt.getTime() > 10 * 60_000) return q;
  return Math.abs(q.price - anchor.price) / anchor.price > CALIBRATION_TOLERANCE ? null : q;
}

/**
 * Quotes for every followed symbol, best source per symbol.
 * One Sina batch, one paid request, Eastmoney per symbol in parallel, its K-line host for what is still missing.
 */
export async function fetchQuotes(now = new Date()): Promise<RoutedQuote[]> {
  // The fast group only: the equities poll on their own schedule and must not join this request.
  const [paid, sina] = await Promise.allSettled([fetchPaidIfDue(now), fetchSinaQuotes(SINA_FAST)]);
  const routed: RoutedQuote[] = [];
  const seen = new Set<string>();
  if (paid.status === "fulfilled" && paid.value) {
    recordAnchor(paid.value);
    routed.push({ ...paid.value, delayed: now.getTime() - paid.value.quoteAt.getTime() > FRESH_MS });
    seen.add(paid.value.symbol);
  }
  if (sina.status === "fulfilled") {
    for (const q of sina.value) {
      if (seen.has(q.symbol)) continue;
      const ok = calibrate(q);
      if (!ok) continue;
      routed.push(withDelay(ok, now.getTime()));
      seen.add(q.symbol);
    }
  }
  for (const q of await fetchEastQuotes()) {
    if (seen.has(q.symbol)) continue;
    const ok = calibrate(q);
    if (!ok) continue;
    routed.push(withDelay(ok, now.getTime()));
    seen.add(q.symbol);
  }
  // What neither source answered is read off Eastmoney's K-line host, which is not the host that
  // refuses: the ten-year yield has no Sina code, and on 2026-12-17 the quote host closed every
  // connection for a day while the K-line host kept answering.
  for (const def of FAST_SYMBOLS) {
    if (seen.has(def.key)) continue;
    const q = await fetchEastBarQuote(def.key).catch(() => null);
    if (!q) continue;
    const ok = calibrate(q);
    if (!ok) continue;
    routed.push(withDelay(ok, now.getTime()));
    seen.add(q.symbol);
  }
  return routed;
}

let lastPaidAt = 0;

/** The paid source is polled on its own (configurable) cadence, not with every free poll. */
async function fetchPaidIfDue(now: Date): Promise<Quote | null> {
  // The receipt identity buckets by poll interval, so calling every cycle costs quota once per
  // interval and reuses the saved answer in between.
  const result = await fetchPaidQuote(String(Math.floor(now.getTime() / (paidPollSeconds() * 1000))));
  lastPaidAt = now.getTime();
  return result?.quote ?? null;
}

/** How long ago the last paid attempt started (for diagnostics). */
export const paidLastAttemptAgo = () => lastPaidAt ? Date.now() - lastPaidAt : null;

/** The gold ETFs and miners on their own, slower poll: Eastmoney carries each of them, Sina backs up the ones it refuses. */
export async function fetchEquityQuotes(now = new Date()): Promise<RoutedQuote[]> {
  const defs = EQUITY_SYMBOLS.map((key) => symbolDef(key)!);
  const east = await fetchEastQuotes(defs);
  const got = new Set(east.map((q) => q.symbol));
  const missing = defs.filter((d) => !got.has(d.key));
  // Sina's own failure is not rethrown: the round is judged by what is missing either way.
  const fromSina = missing.length ? await fetchSinaQuotes(missing).catch(() => []) : [];
  return [...east, ...fromSina].map((q) => withDelay(q, now.getTime()));
}
