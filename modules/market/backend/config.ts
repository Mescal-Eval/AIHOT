// The market module's own environment reads. Every name here is listed in market.env.example
// (the architecture test checks both directions); paid-request switches come from the engine.
import { credential } from "@aihot/backend/config";

export type PaidProvider = "goldapi" | "metalsdev";

export function paidProvider(): PaidProvider | null {
  const raw = process.env.MARKET_DATA_PROVIDER?.trim().toLowerCase();
  return raw === "goldapi" || raw === "metalsdev" ? raw : null;
}

export const paidApiKey = () => credential("collectors", "MARKET_DATA_API_KEY");

/** Poll the paid source at most this often (seconds); free tiers are small, so the floor is 60. */
export function paidPollSeconds(): number {
  const parsed = Number.parseInt(process.env.MARKET_PAID_POLL_SECONDS ?? "60", 10);
  return Number.isFinite(parsed) && parsed >= 60 ? parsed : 60;
}

export const marketConfigured = () => paidProvider() !== null && paidApiKey() !== null;
