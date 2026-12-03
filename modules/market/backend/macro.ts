// Macro drivers beyond the price itself: the 10-year real yield and breakeven inflation (FRED,
// daily, keyless CSV) and the CFTC commitment-of-traders managed-money net positioning for COMEX
// gold (weekly official report, Socrata JSON through the egress proxy). These are the inputs a
// gold quant reference is actually judged on — price-only indicators lag behind what everyone sees.
import { sql } from "@aihot/backend/db";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { addDays } from "@aihot/contracts/time";

export const SERIES = {
  realYield: "real_yield_10y",
  breakeven: "breakeven_10y",
  cotNetLong: "cot_gold_net_long",
} as const;

export type SeriesKey = (typeof SERIES)[keyof typeof SERIES];

const FRED_CSV = (series: string, days: number) =>
  `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${series}&cosd=${addDays(new Date().toISOString().slice(0, 10), -days)}`;

const COT_URL =
  "https://publicreporting.cftc.gov/resource/6dca-aqww.json?%24limit=600&%24order=report_date_as_yyyy_mm_dd%20DESC";

async function fetchFred(fredId: string, days: number): Promise<Array<{ day: string; value: number }>> {
  const res = requireOk(await guardedFetch(FRED_CSV(fredId, days), {
    timeoutMs: 30_000, route: "egress", maxBytes: 256 * 1024,
  }), "fred csv");
  const out: Array<{ day: string; value: number }> = [];
  // CSV: observation_date,<id> — missing days publish an empty value.
  for (const line of res.text().trim().split("\n").slice(1)) {
    const [day, raw] = line.split(",");
    const value = Number(raw);
    if (day && Number.isFinite(value)) out.push({ day: day!.trim(), value });
  }
  return out;
}

interface CotRow { market_and_exchange_names?: string; report_date_as_yyyy_mm_dd?: string; noncomm_positions_long_all?: string; noncomm_positions_short_all?: string }

/** Managed-money net long for COMEX gold (the report covers Tuesday positions, published Friday). */
async function fetchCotGold(): Promise<Array<{ day: string; value: number }>> {
  const res = requireOk(await guardedFetch(COT_URL, { timeoutMs: 40_000, route: "egress", maxBytes: 4 * 1024 * 1024 }), "cot json");
  const all = JSON.parse(res.text()) as CotRow[];
  const out: Array<{ day: string; value: number }> = [];
  for (const r of all) {
    if (r.market_and_exchange_names !== "GOLD - COMMODITY EXCHANGE INC.") continue;
    const long = Number(r.noncomm_positions_long_all);
    const short = Number(r.noncomm_positions_short_all);
    const day = r.report_date_as_yyyy_mm_dd?.slice(0, 10);
    if (Number.isFinite(long) && Number.isFinite(short) && day) out.push({ day, value: long - short });
  }
  return out;
}

/** Upsert helper (the driver writes the fetched rows; object keys are the columns). */
async function storeSeries(series: SeriesKey, rows: Array<{ day: string; value: number }>, label: string): Promise<number> {
  if (!rows.length) return 0;
  const values = rows.map((r) => ({ series, day: r.day, value: r.value, source_name: label }));
  const stored = await sql`
    INSERT INTO market_macro ${sql(values)}
    ON CONFLICT (series, day) DO UPDATE SET value = EXCLUDED.value, fetched_at = now()
    RETURNING 1`;
  return stored.count;
}

export interface MacroFetchResult { fredRows: number; cotRows: number }

/** The macro refresh task: FRED daily rates + the weekly COT report. */
export async function refreshMacro(now = new Date()): Promise<MacroFetchResult> {
  const cutoff = addDays(now.toISOString().slice(0, 10), -400);
  const [realYieldRows, breakevenRows, cotRows] = await Promise.all([
    fetchFred("DFII10", 400),
    fetchFred("T10YIE", 400),
    fetchCotGold(),
  ]);
  const fredRows = realYieldRows.filter((r) => r.day >= cutoff);
  const breakevenFiltered = breakevenRows.filter((r) => r.day >= cutoff);
  const cot = cotRows.filter((r) => r.day >= "2020-01-01");
  return {
    fredRows: (await storeSeries(SERIES.realYield, fredRows, "FRED")) + (await storeSeries(SERIES.breakeven, breakevenFiltered, "FRED")),
    cotRows: await storeSeries(SERIES.cotNetLong, cot, "CFTC"),
  };
}

// ── 沪金溢价：国内价与国际价的差，中国需求的独有信号 ─────────────────────────────────────

export interface ShfePremium { percent: number; implied: number; au0: number; note: string }

/** 沪金对国际价的溢价%：AU0（元/克）÷（XAUUSD × 汇率 ÷ 31.1035）− 1。正=国内溢价（需求强）。 */
export function computePremium(au0: number, xauUsd: number, usdcny: number): ShfePremium | null {
  if (!(au0 > 0 && xauUsd > 0 && usdcny > 0)) return null;
  const implied = (xauUsd * usdcny) / 31.1035; // 美元/盎司 → 元/克
  const percent = (au0 / implied - 1) * 100;
  let note: string;
  if (percent >= 1.5) note = `国内较国际溢价 ${percent.toFixed(2)}%，内盘需求偏强`;
  else if (percent <= -1.5) note = `国内较国际贴水 ${Math.abs(percent).toFixed(2)}%，内盘需求偏弱`;
  else note = `内外盘价差 ${percent > 0 ? "+" : ""}${percent.toFixed(2)}%，处于正常区间`;
  return { percent, implied, au0, note };
}

// ── Interpretation ──────────────────────────────────────────────────────────────────────

export interface MacroPoint { day: string; value: number }

export interface MacroSeriesView {
  key: string;
  label: string;
  unit: string;
  latest: number;
  previous: number | null;
  delta: number | null;
  note: string;
}

/** Percentile of the latest value within the whole stored history (0–100). */
function percentile(values: number[], latest: number): number {
  const below = values.filter((v) => v <= latest).length;
  return Math.round((below / values.length) * 100);
}

export function interpretCot(points: MacroPoint[]): MacroSeriesView {
  const latest = points.at(-1)!;
  const prev = points.at(-2) ?? null;
  const weekly = prev ? latest.value - prev.value : null;
  const pct = percentile(points.map((p) => p.value), latest.value);
  let note: string;
  if (weekly !== null && Math.abs(weekly) >= 10000) {
    note = `周变化 ${weekly > 0 ? "+" : ""}${weekly.toLocaleString("en-US")} 手，方向性调整`;
  } else if (pct >= 90) {
    note = `处于近一年 ${(100 - pct).toFixed(0)}% 分位的拥挤多头区`;
  } else if (pct <= 10) {
    note = `处于近一年 ${pct.toFixed(0)}% 分位的拥挤空头区`;
  } else {
    note = `处于近一年 ${pct.toFixed(0)}% 分位，仓位中性`;
  }
  return { key: "cot_net_long", label: "COT 管理基金净多头（COMEX 金）", unit: "手", latest: latest.value, previous: prev?.value ?? null, delta: weekly, note };
}

export function interpretRates(realYield: MacroPoint[], breakeven: MacroPoint[]): MacroSeriesView[] {
  const out: MacroSeriesView[] = [];
  for (const [points, label, key, direction] of [
    [realYield, "10年实际利率", "real_yield_10y", -1],
    [breakeven, "10年盈亏通胀", "breakeven_10y", 1],
  ] as const) {
    if (!points.length) continue;
    const latest = points.at(-1)!;
    const prev = points.at(-2) ?? null;
    const deltaBp = prev ? Math.round((latest.value - prev.value) * 100) : null;
    let note = "日度变化平稳";
    if (deltaBp !== null && Math.abs(deltaBp) >= 10) note = `单日 ${deltaBp > 0 ? "+" : ""}${deltaBp}bp，${deltaBp > 0 ? "压制" : "支撑"}金价`;
    out.push({ key, label, unit: "%", latest: latest.value, previous: prev?.value ?? null, delta: deltaBp, note: `${note}；与金价${direction > 0 ? "同向" : "反向"}联动的宏观锚` });
  }
  return out;
}

export interface MacroSnapshot {
  updated: string | null;
  rates: MacroSeriesView[];
  cot: MacroSeriesView | null;
  premium: ShfePremium | null;
  nextEvents: Array<{ day: string; label: string; exact: boolean }>;
}

/** The dashboard's read face: latest values, deltas and one-line notes, plus the SHFE premium. */
export async function macroSnapshot(now = new Date()): Promise<MacroSnapshot> {
  const rows = await sql<{ series: string; day: string; value: number }[]>`
    SELECT series, to_char(day, 'YYYY-MM-DD') AS day, value FROM market_macro ORDER BY day`;
  const bySeries = (key: string) => rows.filter((r) => r.series === key).map((r) => ({ day: r.day, value: r.value }));
  const rates = interpretRates(bySeries(SERIES.realYield), bySeries(SERIES.breakeven));
  const cotPoints = bySeries(SERIES.cotNetLong);
  const cot = cotPoints.length >= 2 ? interpretCot(cotPoints) : null;
  const quotes = await sql<{ symbol: string; price: number }[]>`
    SELECT symbol, price FROM market_quotes WHERE symbol IN ('AU0', 'XAUUSD', 'USDCNY')`;
  const priceOf = (key: string) => quotes.find((q) => q.symbol === key)?.price ?? null;
  const premium = computePremium(priceOf("AU0") ?? 0, priceOf("XAUUSD") ?? 0, priceOf("USDCNY") ?? 0);
  const [updated] = await sql<{ fetched: string | null }[]>`
    SELECT to_char(max(fetched_at) AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS fetched FROM market_macro`;
  return { updated: updated?.fetched ?? null, rates, cot, premium, nextEvents: upcomingEvents(now) };
}

// ── Data calendar ───────────────────────────────────────────────────────────────────────

/** Officially published FOMC decision days (the second day of each meeting). */
const FOMC_DAYS = ["2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09"];

function firstFriday(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const offset = (5 - d.getUTCDay() + 7) % 7;
  const friday = addDays(day, offset);
  // New Year's Day is a market holiday: the report slips a week.
  return friday.endsWith("-01-01") ? addDays(friday, 7) : friday;
}

/** The next macro events after `now`, computed (release calendars are published yearly). */
export function upcomingEvents(now = new Date): Array<{ day: string; label: string; exact: boolean }> {
  const today = now.toISOString().slice(0, 10);
  const out: Array<{ day: string; label: string; exact: boolean }> = [];
  for (const day of FOMC_DAYS) if (day >= today) out.push({ day, label: "FOMC 利率决议", exact: true });
  // 非农：每月第一个周五；CPI：通常中旬——都是惯例推断，标注"预计"。
  let month = today.slice(0, 7);
  for (let i = 0; i < 2; i++) {
    const [y, m] = month.split("-").map(Number);
    const nextMonth = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    const nfp = firstFriday(`${nextMonth}-01`);
    if (nfp >= today) out.push({ day: nfp, label: "非农就业（预计，以 BLS 为准）", exact: false });
    month = nextMonth;
  }
  for (let i = 0; i < 2; i++) {
    const [y, m] = month.split("-").map(Number);
    const nextMonth = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    const day = `${nextMonth}-13`;
    if (day >= today) out.push({ day, label: "CPI 通胀数据（预计中旬，以 BLS 为准）", exact: false });
    month = nextMonth;
  }
  return out.sort((a, b) => a.day.localeCompare(b.day)).slice(0, 4);
}

export { addDays };
