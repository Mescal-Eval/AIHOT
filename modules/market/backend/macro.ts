// Macro drivers beyond the price itself: the 10-year real yield and breakeven inflation (FRED,
// daily, keyless CSV) and the CFTC commitment-of-traders managed-money net positioning for COMEX
// gold (weekly official report, Socrata JSON through the egress proxy). These are the inputs a
// gold quant reference is actually judged on — price-only indicators lag behind what everyone sees.
import { sql } from "@aihot/backend/db";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { addDays, beijingDate, beijingTime, BEIJING_TIMEZONE } from "@aihot/contracts/time";
import { dailyCandles } from "./candles.ts";
import { fetchEastShares } from "./providers/eastmoney.ts";
import { ETF_SYMBOLS } from "./symbols.ts";

export const SERIES = {
  realYield: "real_yield_10y",
  breakeven: "breakeven_10y",
  cotNetLong: "cot_gold_net_long",
} as const;

export type SeriesKey = (typeof SERIES)[keyof typeof SERIES];

const FRED_CSV = (series: string, days: number) =>
  `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${series}&cosd=${addDays(new Date().toISOString().slice(0, 10), -days)}`;

// Server-side filtered to COMEX gold: a few hundred rows cover the report's whole history.
const COT_URL = `https://publicreporting.cftc.gov/resource/6dca-aqww.json?${new URLSearchParams({
  $limit: "2000",
  $order: "report_date_as_yyyy_mm_dd DESC",
  $where: "market_and_exchange_names='GOLD - COMMODITY EXCHANGE INC.'",
})}`;

/** Rows of a FRED graph CSV (observation_date,<id>). A holiday publishes an empty value, not a zero. */
export function parseFredCsv(text: string): Array<{ day: string; value: number }> {
  const out: Array<{ day: string; value: number }> = [];
  for (const line of text.trim().split("\n").slice(1)) {
    const [day, raw] = line.split(",");
    const value = raw?.trim() ? Number(raw) : NaN;
    if (day && Number.isFinite(value)) out.push({ day: day.trim(), value });
  }
  return out;
}

async function fetchFred(fredId: string, days: number): Promise<Array<{ day: string; value: number }>> {
  const res = requireOk(await guardedFetch(FRED_CSV(fredId, days), {
    timeoutMs: 30_000, route: "egress", maxBytes: 256 * 1024,
  }), "fred csv");
  return parseFredCsv(res.text());
}

interface CotRow { market_and_exchange_names?: string; report_date_as_yyyy_mm_dd?: string; noncomm_positions_long_all?: string; noncomm_positions_short_all?: string }

/** Managed-money net long for COMEX gold (the report covers Tuesday positions, published Friday). */
async function fetchCotGold(): Promise<Array<{ day: string; value: number }>> {
  const res = requireOk(await guardedFetch(COT_URL, { timeoutMs: 40_000, route: "egress", maxBytes: 16 * 1024 * 1024 }), "cot json");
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
async function storeSeries(series: string, rows: Array<{ day: string; value: number }>, label: string): Promise<number> {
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

/** Percentile of the latest value within the values given (0–100). */
function percentile(values: number[], latest: number): number {
  const below = values.filter((v) => v <= latest).length;
  return Math.round((below / values.length) * 100);
}

export function interpretCot(points: MacroPoint[]): MacroSeriesView {
  const latest = points.at(-1)!;
  const prev = points.at(-2) ?? null;
  const weekly = prev ? latest.value - prev.value : null;
  // The percentile is read against the last year of reports, as the note says.
  const yearAgo = addDays(latest.day, -400);
  const pct = percentile(points.filter((p) => p.day >= yearAgo).map((p) => p.value), latest.value);
  const zone = pct >= 90 ? `处于近一年 ${(100 - pct).toFixed(0)}% 分位的高位，多头拥挤`
    : pct <= 10 ? `处于近一年 ${pct.toFixed(0)}% 分位的低位，多头仓位已明显撤离`
    : `处于近一年 ${pct.toFixed(0)}% 分位，仓位中性`;
  const note = weekly !== null && Math.abs(weekly) >= 10000
    ? `${zone}；周变化 ${weekly > 0 ? "+" : ""}${weekly.toLocaleString("en-US")} 手，方向性调整`
    : zone;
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

// ── Gold next to silver, and to the funds that hold it ──────────────────────────────────────

export interface GoldSilverRatio {
  /** Ounces of silver one ounce of gold buys. */
  value: number;
  /** Today's move of the ratio itself, in percent. */
  changePercent: number | null;
  /** Where the value sits among the last year of daily closes (0–100); null without enough history. */
  percentile: number | null;
  note: string;
}

/** 金银比：伦敦金现 ÷ 伦敦银现，当前值、当日变化，以及它在近一年日线里的位置。 */
export function goldSilverRatio(
  gold: number, silver: number, goldPrevious: number | null, silverPrevious: number | null,
  history: ReadonlyArray<{ gold: number; silver: number }>,
): GoldSilverRatio | null {
  if (!(gold > 0 && silver > 0)) return null;
  const value = gold / silver;
  const previous = goldPrevious && silverPrevious ? goldPrevious / silverPrevious : null;
  const changePercent = previous ? ((value / previous) - 1) * 100 : null;
  // A percentile of a few points says nothing: a quarter of daily closes is the least it takes.
  const year = history.slice(-250).filter((h) => h.gold > 0 && h.silver > 0).map((h) => h.gold / h.silver);
  const pct = year.length >= 60 ? percentile(year, value) : null;
  const note = pct === null ? ""
    : pct >= 80 ? `处于近一年 ${pct}% 分位，黄金相对白银偏强`
    : pct <= 20 ? `处于近一年 ${pct}% 分位，黄金相对白银偏弱`
    : `处于近一年 ${pct}% 分位，金银相对强弱居中`;
  return { value, changePercent, percentile: pct, note };
}

/** Series key of an ETF's shares outstanding in market_macro (value in 亿份). */
export const ETF_SERIES = (symbol: string) => `etf_shares_${symbol}`;

export interface EtfFlowView {
  symbol: string;
  name: string;
  /** Shares outstanding at the latest morning snapshot, in 亿份. */
  shares: number;
  day: string;
  /** The snapshot before it, and the change since (percent). */
  previousDay: string | null;
  changePercent: number | null;
}

/** The daily job's flow snapshot: each tracked ETF's shares outstanding, stored under the Beijing day.
 * A fetch the source refuses is owed, not thrown — the catch-up job retries the day's missing rows. */
export async function snapshotEtfShares(now = new Date(), fetcher: typeof fetchEastShares = fetchEastShares): Promise<{ done: string[]; missed: string[] }> {
  const day = beijingDate(now.toISOString());
  const done: string[] = [];
  const missed: string[] = [];
  for (const def of ETF_SYMBOLS) {
    try {
      if (await snapshotEtfSharesFor(def.key, day, fetcher)) done.push(def.key);
      else missed.push(def.key);
    } catch {
      missed.push(def.key);
    }
  }
  return { done, missed };
}

/** One ETF's shares into its series for the day; false when the source answers without a figure. */
export async function snapshotEtfSharesFor(symbol: string, day: string, fetcher: typeof fetchEastShares = fetchEastShares): Promise<boolean> {
  const shares = await fetcher(symbol);
  if (shares === null) return false;
  await storeSeries(ETF_SERIES(symbol), [{ day, value: shares / 1e8 }], "东方财富");
  return true;
}

function interpretEtf(points: MacroPoint[], def: { key: string; name: string }): EtfFlowView | null {
  const latest = points.at(-1);
  if (!latest) return null;
  const prev = points.at(-2) ?? null;
  return {
    symbol: def.key, name: def.name, shares: latest.value, day: latest.day, previousDay: prev?.day ?? null,
    changePercent: prev && prev.value > 0 ? ((latest.value / prev.value) - 1) * 100 : null,
  };
}

/** A year of daily closes of both metals, paired by Beijing day; today's forming bar is left out. */
async function ratioHistory(now: Date): Promise<Array<{ gold: number; silver: number }>> {
  const today = beijingDate(now.toISOString());
  const [gold, silver] = await Promise.all([dailyCandles("XAUUSD", 260), dailyCandles("XAGUSD", 260)]);
  const byDay = new Map(silver.map((b) => [beijingDate(b.ts.toISOString()), b.close]));
  return gold.flatMap((b) => {
    const day = beijingDate(b.ts.toISOString());
    const close = byDay.get(day);
    return day < today && close ? [{ gold: b.close, silver: close }] : [];
  });
}

export interface MacroSnapshot {
  updated: string | null;
  rates: MacroSeriesView[];
  cot: MacroSeriesView | null;
  premium: ShfePremium | null;
  /** The gold/silver ratio and the gold ETFs' shares: what else trades on gold. */
  ratio: GoldSilverRatio | null;
  etfs: EtfFlowView[];
  nextEvents: MacroEvent[];
}

/** The dashboard's read face: latest values, deltas and one-line notes, plus the SHFE premium. */
export async function macroSnapshot(now = new Date()): Promise<MacroSnapshot> {
  const rows = await sql<{ series: string; day: string; value: number }[]>`
    SELECT series, to_char(day, 'YYYY-MM-DD') AS day, value FROM market_macro ORDER BY day`;
  const bySeries = (key: string) => rows.filter((r) => r.series === key).map((r) => ({ day: r.day, value: r.value }));
  const rates = interpretRates(bySeries(SERIES.realYield), bySeries(SERIES.breakeven));
  const cotPoints = bySeries(SERIES.cotNetLong);
  const cot = cotPoints.length >= 2 ? interpretCot(cotPoints) : null;
  const quotes = await sql<{ symbol: string; price: number; previous_close: number | null }[]>`
    SELECT symbol, price, previous_close FROM market_quotes WHERE symbol IN ('AU0', 'XAUUSD', 'USDCNY', 'XAGUSD')`;
  const priceOf = (key: string) => quotes.find((q) => q.symbol === key)?.price ?? null;
  const premium = computePremium(priceOf("AU0") ?? 0, priceOf("XAUUSD") ?? 0, priceOf("USDCNY") ?? 0);
  const [updated, history] = await Promise.all([
    sql<{ fetched: string | null }[]>`
      SELECT to_char(max(fetched_at) AT TIME ZONE ${BEIJING_TIMEZONE}, 'YYYY-MM-DD HH24:MI') AS fetched FROM market_macro`,
    ratioHistory(now),
  ]);
  const quote = (key: string) => quotes.find((q) => q.symbol === key);
  const gold = quote("XAUUSD");
  const silver = quote("XAGUSD");
  const ratio = gold && silver ? goldSilverRatio(gold.price, silver.price, gold.previous_close, silver.previous_close, history) : null;
  const etfs = ETF_SYMBOLS.flatMap((def) => interpretEtf(bySeries(ETF_SERIES(def.key)), def) ?? []);
  return { updated: updated[0]?.fetched ?? null, rates, cot, premium, ratio, etfs, nextEvents: upcomingEvents(now) };
}

// ── Data calendar ───────────────────────────────────────────────────────────────────────

/**
 * FOMC decision days (the second day of each meeting), from the Fed's published calendars; the
 * 2027–2028 dates are the ones the Fed lists as tentative.
 */
const FOMC_DAYS = [
  "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
  "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09", "2027-07-28", "2027-09-15", "2027-10-27", "2027-11-17",
  "2028-01-26",
];

function firstFriday(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const offset = (5 - d.getUTCDay() + 7) % 7;
  const friday = addDays(day, offset);
  // New Year's Day is a market holiday: the report slips a week.
  return friday.endsWith("-01-01") ? addDays(friday, 7) : friday;
}

/** The Wednesday nearest the 12th: CPI lands mid-month on a weekday (BLS: usually Tue–Thu). */
function midMonthWednesday(day: string): string {
  const twelfth = new Date(`${day}T00:00:00Z`);
  const back = (twelfth.getUTCDay() - 3 + 7) % 7;
  const before = addDays(day, -back);
  return back <= 3 ? before : addDays(before, 7);
}

function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** The n-th Sunday of a month, as YYYY-MM-DD. */
function nthSunday(year: number, month: number, n: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const date = 1 + ((7 - first.getUTCDay()) % 7) + 7 * (n - 1);
  return `${year}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
}

/** US daylight time: from the second Sunday of March to the first Sunday of November. */
function usDaylight(day: string): boolean {
  const year = Number(day.slice(0, 4));
  return day >= nthSunday(year, 3, 2) && day < nthSunday(year, 11, 1);
}

/** A US release's moment on the Beijing clock: its Eastern Time hour is UTC−4 in US daylight time, UTC−5 otherwise. */
export function easternReleaseBeijing(day: string, hour: number, minute = 0): { day: string; time: string } {
  const utcHour = hour + (usDaylight(day) ? 4 : 5);
  const instant = new Date(`${day}T${String(utcHour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);
  return { day: beijingDate(instant), time: beijingTime(instant) };
}

export interface MacroEvent {
  /** Where it happens: the release's own calendar day (the US date). */
  day: string;
  label: string;
  exact: boolean;
  /** The same moment on a Beijing clock: an FOMC decision lands at 02:00–03:00 the next morning. */
  beijing: { day: string; time: string };
}

/** FOMC statements at 14:00 Eastern; the payrolls and CPI reports at 08:30. */
const RELEASE_HOUR = { fomc: 14, data: 8 } as const;
const RELEASE_MINUTE = { fomc: 0, data: 30 } as const;

/**
 * The calendar from the Beijing day `from` on: the FOMC dates are official; 非农 (first Friday) and
 * CPI (mid-month Wednesday) are inferred from the usual pattern and marked 预计, since the BLS release
 * calendar is not reachable to read. Each carries its Beijing moment; those before `cutoff` (a
 * "YYYY-MM-DD HH:mm" on the Beijing clock) are left out, and the rest are soonest first.
 */
function calendarEvents(from: string, cutoff: string): MacroEvent[] {
  const out: MacroEvent[] = [];
  for (const day of FOMC_DAYS) if (day >= from) out.push({ day, label: "FOMC 利率决议", exact: true, beijing: easternReleaseBeijing(day, RELEASE_HOUR.fomc, RELEASE_MINUTE.fomc) });
  let month = from.slice(0, 7);
  for (let i = 0; i < 3; i++) {
    const nfp = firstFriday(`${month}-01`);
    if (nfp >= from) out.push({ day: nfp, label: "非农就业", exact: false, beijing: easternReleaseBeijing(nfp, RELEASE_HOUR.data, RELEASE_MINUTE.data) });
    const cpi = midMonthWednesday(`${month}-12`);
    if (cpi >= from) out.push({ day: cpi, label: "CPI 通胀数据", exact: false, beijing: easternReleaseBeijing(cpi, RELEASE_HOUR.data, RELEASE_MINUTE.data) });
    month = nextMonth(month);
  }
  return out.filter((e) => moment(e) >= cutoff).sort((a, b) => moment(a).localeCompare(moment(b))).slice(0, 6);
}

const moment = (e: MacroEvent) => `${e.beijing.day} ${e.beijing.time}`;

/** The next macro events after `now`, each listed until its Beijing moment has passed. */
export function upcomingEvents(now = new Date()): MacroEvent[] {
  const today = beijingDate(now.toISOString());
  return calendarEvents(today, `${today} ${beijingTime(now)}`);
}

/** The macro releases of the last `minutes`, latest first: the window a jump on the tape may belong to. */
export function recentEvents(now = new Date(), minutes = 60): MacroEvent[] {
  const since = new Date(now.getTime() - minutes * 60_000);
  return calendarEvents(beijingDate(since.toISOString()), `${beijingDate(since.toISOString())} ${beijingTime(since)}`)
    .filter((e) => moment(e) <= `${beijingDate(now.toISOString())} ${beijingTime(now)}`)
    .reverse();
}

export { addDays };
