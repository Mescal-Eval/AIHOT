// The paid gold-quote source (goldapi.io or metals.dev), behind the engine's receipts and budget
// breaker. Both vendors sell spot XAU (+FX) only — no futures, no dollar index, no yields, no
// intraday bars — so the paid feed's job is one thing: a trustworthy, SLA-backed XAU/USD anchor.
import { ProviderRejectedError, paidRequest } from "@aihot/backend/providers/receipts";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { paidApiKey, paidProvider } from "../config.ts";
import type { Quote } from "./types.ts";

export const PAID_SERVICE = "market-data";

interface PaidResult {
  quote: Quote;
  receiptId: number;
  reused: boolean;
}

function providerRejected(status: number, what: string, text: string): ProviderRejectedError {
  // 401/403/429 are the operator's account problem (stop calling, page the owner); other statuses
  // may heal, so they stay "unknown" failures to the receipt ledger.
  return new ProviderRejectedError(`paid gold quotes ${what}: HTTP ${status} ${text.slice(0, 200)}`, status, status === 401 || status === 403 || status === 429);
}

/** goldapi.io: GET /api/XAU/USD with an x-access-token header; prices in USD per troy ounce. */
async function callGoldapi(key: string): Promise<Call> {
  const res = await guardedFetch("https://www.goldapi.io/api/XAU/USD", {
    headers: { "x-access-token": key, accept: "application/json" },
    timeoutMs: 20_000,
    route: "direct",
    maxBytes: 256 * 1024,
  });
  if (res.status !== 200) throw providerRejected(res.status, "goldapi latest", res.text());
  const json = JSON.parse(res.text()) as {
    timestamp?: number; price?: number; open_price?: number; prev_close_price?: number; low_price?: number; high_price?: number;
  };
  if (typeof json.price !== "number" || json.price <= 0) throw new Error("goldapi latest: no price in answer");
  return {
    price: json.price,
    open: json.open_price ?? null,
    high: json.high_price ?? null,
    low: json.low_price ?? null,
    previousClose: json.prev_close_price ?? null,
    quoteAt: typeof json.timestamp === "number" ? new Date(json.timestamp * 1000) : new Date(),
  };
}

/** metals.dev: GET /v1/latest?api_key=…; metals.gold in USD per troy ounce, currencies alongside. */
async function callMetalsdev(key: string): Promise<Call> {
  const res = await guardedFetch(`https://api.metals.dev/v1/latest?api_key=${encodeURIComponent(key)}&currency=USD&unit=toz`, {
    headers: { accept: "application/json" },
    timeoutMs: 20_000,
    route: "direct",
    maxBytes: 512 * 1024,
  });
  if (res.status !== 200) throw providerRejected(res.status, "metals.dev latest", res.text());
  const json = JSON.parse(res.text()) as { metals?: { gold?: number } };
  const price = json.metals?.gold;
  if (typeof price !== "number" || price <= 0) throw new Error("metals.dev latest: no gold price in answer");
  return { price, open: null, high: null, low: null, previousClose: null, quoteAt: new Date() };
}

interface Call {
  price: number;
  open: number | null;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  quoteAt: Date;
}

/**
 * One paid XAU/USD poll. The receipt identity buckets by minute so a re-run within the poll
 * interval reuses the saved answer instead of spending quota again.
 */
export async function fetchPaidQuote(bucket: string): Promise<PaidResult | null> {
  const provider = paidProvider();
  const key = paidApiKey();
  if (provider !== "goldapi" && provider !== "metalsdev") return null;
  if (!key) return null;
  const receipt = await paidRequest(
    { service: PAID_SERVICE, purpose: "market_quote", subject: "XAUUSD", identity: { provider, bucket }, requestSummary: { provider } },
    async () => ({ response: provider === "goldapi" ? await callGoldapi(key) : await callMetalsdev(key) }),
  );
  const call = receipt.response as Call;
  return {
    quote: {
      symbol: "XAUUSD", price: call.price,
      open: call.open, high: call.high, low: call.low, previousClose: call.previousClose,
      quoteAt: call.quoteAt, sourceName: provider === "goldapi" ? "GoldAPI" : "metals.dev",
    },
    receiptId: receipt.receiptId,
    reused: receipt.reused,
  };
}
