// The module's public read layer: the API routes, the RSS, the Agent answers and the page all read
// through these functions and nowhere else, like publication/ does for the news side.
import { sql } from "@aihot/backend/db";
import { addDays, beijingAt, beijingMidnight, BEIJING_TIMEZONE } from "@aihot/contracts/time";
import { dailyCandles, intradayCandles } from "./candles.ts";
import { keyLevels, type LevelSet } from "./levels.ts";
import { PUSH_RULES, aggregateSignalPerformance, reviewBreakouts, type BreakoutReview } from "./rules.ts";
import { upcomingEvents, type MacroEvent } from "./macro.ts";
import { impactVerdict, type Impact, type ImpactVerdict } from "./impact.ts";
import { FRAME_DEFS, FRAMES, type Frame } from "./frames.ts";
import { stanceZh, type StanceWord } from "./stance.ts";
import { SYMBOLS, symbolDef } from "./symbols.ts";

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

/** The latest stored quote of every followed symbol, in the site's order (metals, domestic, drivers, then the equities). */
export async function latestQuotes(): Promise<QuoteRow[]> {
  const rows = await sql<Record<string, unknown>[]>`SELECT * FROM market_quotes`;
  const rank = (symbol: string) => {
    const at = SYMBOLS.findIndex((s) => s.key === symbol);
    return at === -1 ? SYMBOLS.length : at;
  };
  return rows.sort((a, b) => rank(String(a.symbol)) - rank(String(b.symbol))).map((r) => {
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

// ── The daily report's market block ───────────────────────────────────────────────────────

export interface DayBarRow {
  /** The bar's trading day (YYYY-MM-DD, Beijing). */
  day: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** The close against the bar before it, in percent; null when that bar is not stored. */
  changePercent: number | null;
}

/** The last daily bar closed before the Beijing day `day`: what a report published that morning reviews. */
export async function lastClosedBar(symbol: string, day: string): Promise<DayBarRow | null> {
  const rows = await sql<{ day: string; open: number; high: number; low: number; close: number }[]>`
    SELECT to_char(ts AT TIME ZONE ${BEIJING_TIMEZONE}, 'YYYY-MM-DD') AS day, open, high, low, close FROM market_candles
    WHERE symbol = ${symbol} AND bar = '1d' AND ts < ${beijingMidnight(day)}::timestamptz
    ORDER BY ts DESC LIMIT 2`;
  const [bar, before] = rows;
  if (!bar) return null;
  return { ...bar, changePercent: before ? ((bar.close / before.close) - 1) * 100 : null };
}

export interface DayReport {
  date: string;
  /** The day before's bars, London gold and SHFE gold. */
  bars: Array<{ symbol: string; name: string; unit: string; digits: number } & DayBarRow>;
  /** The day before's signals worth a push, in the order they fired. */
  advisories: AdvisoryRow[];
  /** The day before's selected news counted by its classified direction for gold. */
  drivers: { bullish: number; bearish: number; neutral: number };
  /** The day's own levels and stance, as the morning paper sets them. */
  snapshot: Awaited<ReturnType<typeof storedDaySnapshot>>;
  stance: Awaited<ReturnType<typeof storedDayStance>>;
  /** The macro events that had not happened when the paper came out (08:00, when the daily is set). */
  events: MacroEvent[];
}

const REPORT_BARS = ["XAUUSD", "AU0"] as const;

/** Everything the market block on the daily report of `date` shows. */
export async function dayReport(date: string): Promise<DayReport> {
  const previous = addDays(date, -1);
  const start = beijingMidnight(previous);
  const end = beijingMidnight(date);
  const [bars, signals, [drivers], snapshot, stance] = await Promise.all([
    Promise.all(REPORT_BARS.map(async (symbol) => {
      const def = symbolDef(symbol)!;
      return { symbol, name: def.name, unit: def.unit, digits: def.digits, bar: await lastClosedBar(symbol, date) };
    })),
    advisoriesForDay("XAUUSD", previous),
    sql<{ bullish: number; bearish: number; neutral: number }[]>`
      SELECT count(*) FILTER (WHERE m.direction = 'bullish')::int AS bullish,
             count(*) FILTER (WHERE m.direction = 'bearish')::int AS bearish,
             count(*) FILTER (WHERE m.direction = 'neutral')::int AS neutral
      FROM market_sentiment m JOIN publications p ON p.article_id = m.article_id
      WHERE p.selected AND p.visibility = 'public'
        AND p.published_at >= ${start}::timestamptz AND p.published_at < ${end}::timestamptz`,
    storedDaySnapshot("XAUUSD", date),
    storedDayStance("XAUUSD", date),
  ]);
  return {
    date,
    bars: bars.flatMap(({ symbol, name, unit, digits, bar }) => (bar ? [{ symbol, name, unit, digits, ...bar }] : [])),
    advisories: signals.filter((a) => a.strength >= 2 && PUSH_RULES.has(a.rule)).slice(0, 8),
    drivers: drivers ?? { bullish: 0, bearish: 0, neutral: 0 },
    snapshot,
    stance,
    events: upcomingEvents(beijingAt(date, "08:00")),
  };
}

/** The stance stored for one day, or null. */
export async function storedDayStance(symbol: string, day: string): Promise<Record<string, unknown> | null> {
  const [row] = await sql<Record<string, unknown>[]>`
    SELECT symbol, to_char(day, 'YYYY-MM-DD') AS day, stance, technical, sentiment, reasons
    FROM market_stance WHERE symbol = ${symbol} AND day = ${day}`;
  return row ?? null;
}

// The day's direction background as stored: the daily technical reading and the news sentiment,
// with the reasons. What the last half hour did is the tape's own reading (TapeRow below).
export interface StanceRow {
  symbol: string;
  day: string;
  stance: StanceWord;
  stanceLabel: string;
  technical: number;
  sentiment: number;
  reasons: string[];
  /** When this reading was taken: the stance follows the tape through the day. */
  asOf: string | null;
}

export async function latestStance(symbol: string): Promise<StanceRow | null> {
  const [row] = await sql<{ symbol: string; day: string; stance: StanceWord; technical: number; sentiment: number; reasons: string[]; as_of: Date | null }[]>`
    SELECT symbol, to_char(day, 'YYYY-MM-DD') AS day, stance, technical, sentiment, reasons, created_at AS as_of
    FROM market_stance WHERE symbol = ${symbol} ORDER BY day DESC LIMIT 1`;
  if (!row) return null;
  const { as_of, ...rest } = row;
  return { ...rest, asOf: as_of ? as_of.toISOString() : null, stanceLabel: stanceZh(row.stance) };
}

export type TapeState = "calm" | "active" | "jump";

/** The tape's latest reading: what the price did in the last half hour against its norms (backend/tape.ts). */
export interface TapeRow {
  symbol: string;
  state: TapeState;
  /** The state in the site's words; a jump names its direction. */
  stateLabel: string;
  /** Percent over the last half hour, signed. */
  move30: number;
  /** Percent over the last hour; null when the bar an hour back was not stored. */
  move60: number | null;
  /** The half-hour move in spreads of its Beijing hour's norm. */
  z30: number;
  /** Futures volume of the last complete half hour against the hour's median; null without futures volume. */
  rvol: number | null;
  /** When the jump the reading is still on began, if it is on one. */
  jumpAt: string | null;
  /** When this reading was taken; it stays as it is while the metal is closed or the quotes stopped. */
  asOf: string;
}

const TAPE_STATE_ZH: Record<TapeState, string> = { calm: "平静", active: "波动放大", jump: "突发" };

/** The latest stored tape reading of one symbol, or null before the first one. */
export async function latestTape(symbol: string): Promise<TapeRow | null> {
  const [row] = await sql<{ symbol: string; state: TapeState; move30: string; move60: string | null; z30: string; rvol: string | null; jump_at: Date | null; jump_direction: "up" | "down" | null; updated_at: Date }[]>`
    SELECT symbol, state, move30, move60, z30, rvol, jump_at, jump_direction, updated_at FROM market_tape WHERE symbol = ${symbol}`;
  if (!row) return null;
  const { jump_at, updated_at, ...rest } = row;
  return {
    ...rest,
    stateLabel: row.state === "jump" && row.jump_direction ? `突发${row.jump_direction === "up" ? "上涨" : "下跌"}` : TAPE_STATE_ZH[row.state],
    move30: Number(row.move30),
    move60: row.move60 === null ? null : Number(row.move60),
    z30: Number(row.z30),
    rvol: row.rvol === null ? null : Number(row.rvol),
    jumpAt: jump_at ? jump_at.toISOString() : null,
    asOf: updated_at.toISOString(),
  };
}

/** One time frame's latest reading, as the stance endpoint's `frames` carry them. */
export interface FrameRow {
  frame: Frame;
  label: string;
  state: TapeState;
  /** The state in the site's words; a jump names its direction. */
  stateLabel: string;
  /** Percent over the frame's window (six bars), signed. */
  move: number;
  /** The move in spreads of its Beijing hour's norm. */
  z: number;
  /** Futures volume of the last complete window against the hour's median; null without fresh futures volume. */
  rvol: number | null;
  jumpAt: string | null;
  /** When this reading was taken; it stays as it is while the metal is closed or the quotes stopped. */
  asOf: string;
}

/** The latest reading on every time frame that has one, shortest first: the half hour off market_tape, the longer frames off market_tape_frame. A frame left out has too short a record yet. */
export async function latestFrames(symbol: string): Promise<FrameRow[]> {
  const [tape, longer] = await Promise.all([
    latestTape(symbol),
    sql<{ frame: Exclude<Frame, "5m">; state: TapeState; move: number; z: number; rvol: number | null; jump_at: Date | null; jump_direction: "up" | "down" | null; updated_at: Date }[]>`
      SELECT frame, state, move, z, rvol, jump_at, jump_direction, updated_at FROM market_tape_frame WHERE symbol = ${symbol}`,
  ]);
  const rows: FrameRow[] = [];
  if (tape) {
    rows.push({ frame: "5m", label: FRAME_DEFS["5m"].label, state: tape.state, stateLabel: tape.stateLabel, move: tape.move30, z: tape.z30, rvol: tape.rvol, jumpAt: tape.jumpAt, asOf: tape.asOf });
  }
  for (const r of [...longer].sort((a, b) => FRAMES.indexOf(a.frame) - FRAMES.indexOf(b.frame))) {
    rows.push({
      frame: r.frame, label: FRAME_DEFS[r.frame].label, state: r.state,
      stateLabel: r.state === "jump" && r.jump_direction ? `突发${r.jump_direction === "up" ? "上涨" : "下跌"}` : TAPE_STATE_ZH[r.state],
      move: r.move, z: r.z, rvol: r.rvol,
      jumpAt: r.jump_at ? r.jump_at.toISOString() : null,
      asOf: r.updated_at.toISOString(),
    });
  }
  return rows;
}

// ── Today's drivers: what the selected news says, per the sentiment classifier ──────────

export interface DriverItem {
  articleId: string;
  title: string;
  direction: "bullish" | "bearish" | "neutral";
  drivers: string[];
  classifiedAt: Date;
}

export interface DriversSummary {
  bullish: number;
  bearish: number;
  neutral: number;
  items: DriverItem[];
}

/** Selected news of the last `hours` with its classified direction: the "today's drivers" card. */
export async function recentDrivers(hours = 24): Promise<DriversSummary> {
  const rows = await sql<{ article_id: string; title: string; direction: "bullish" | "bearish" | "neutral"; drivers: string[]; classified_at: Date }[]>`
    SELECT p.article_id, p.title, m.direction, m.drivers, m.classified_at
    FROM market_sentiment m JOIN publications p ON p.article_id = m.article_id
    WHERE p.selected AND p.visibility = 'public' AND m.classified_at > now() - make_interval(hours => ${hours})
    ORDER BY m.classified_at DESC LIMIT 40`;
  const items: DriverItem[] = rows.map((r) => ({
    articleId: r.article_id, title: r.title, direction: r.direction,
    drivers: Array.isArray(r.drivers) ? r.drivers.slice(0, 3) : [], classifiedAt: r.classified_at,
  }));
  return {
    bullish: items.filter((i) => i.direction === "bullish").length,
    bearish: items.filter((i) => i.direction === "bearish").length,
    neutral: items.filter((i) => i.direction === "neutral").length,
    items,
  };
}

export { intradayCandles, dailyCandles };
export type { LevelSet };

export interface SignalPerformanceRow {
  rule: string;
  total: number;
  success: number;
  fail: number;
  pending: number;
  rate: number | null;
}

/**
 * 命中率复盘：窗口内已触发满 3 个交易日的突破/跌破信号，第三日收盘仍在方向一侧算站住；外加对
 * 突破规则本身的走查（每一天的关键位只由此前的日线算出），规则自己积累样本之前它先说话。
 */
export async function signalPerformance(days = 30): Promise<{ windowDays: number; rules: SignalPerformanceRow[]; review: BreakoutReview }> {
  const signals = await sql<{ rule: string; direction: "up" | "down"; level: number | null; occurred_at: Date }[]>`
    SELECT rule, direction, level, occurred_at FROM market_advisories
    WHERE rule IN ('breakout', 'breakdown') AND occurred_at > now() - make_interval(days => ${days})
    ORDER BY occurred_at`;
  const [bars, history] = await Promise.all([dailyCandles("XAUUSD", 60), dailyCandles("XAUUSD", 2000)]);
  const rules = aggregateSignalPerformance(
    signals.map((s) => ({ rule: s.rule, direction: s.direction, level: s.level, occurredAt: s.occurred_at.toISOString() })),
    bars.map((b) => ({ ts: b.ts, close: b.close })),
  );
  const review = reviewBreakouts(history, symbolDef("XAUUSD")?.roundStep ?? null);
  return { windowDays: days, rules, review };
}

// ── One report's gold impact: the classified direction and what the price did after it ─────────

export type { Impact, ImpactVerdict } from "./impact.ts";

export interface ArticleImpactRow {
  articleId: string;
  title: string;
  direction: "bullish" | "bearish" | "neutral";
  confidence: number;
  drivers: string[];
  publishedAt: string | null;
  impact: Impact | null;
  verdict: ImpactVerdict;
}

/** What the market module knows about one selected report: its direction, drivers and measured impact. */
export async function articleImpact(articleId: string): Promise<ArticleImpactRow | null> {
  const [row] = await sql<{ article_id: string; title: string; direction: "bullish" | "bearish" | "neutral"; confidence: number; drivers: string[]; published_at: Date | null; impact: Impact | null }[]>`
    SELECT p.article_id, p.title, m.direction, m.confidence, m.drivers, p.published_at, m.impact
    FROM publications p JOIN market_sentiment m ON m.article_id = p.article_id
    WHERE p.selected AND p.visibility = 'public' AND p.article_id = ${articleId}`;
  if (!row) return null;
  return {
    articleId: row.article_id, title: row.title, direction: row.direction, confidence: Number(row.confidence),
    drivers: Array.isArray(row.drivers) ? row.drivers : [],
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    impact: row.impact ?? null,
    verdict: impactVerdict(row.direction, row.impact ?? null),
  };
}

/** The marks the module puts on feed cards (ServerModule.cardMarks): direction, confidence, drivers. */
export async function sentimentMarks(articleIds: readonly string[]): Promise<Record<string, { direction: "bullish" | "bearish" | "neutral"; confidence: number; drivers: string[] }>> {
  const ids = [...new Set(articleIds)];
  if (!ids.length) return {};
  const rows = await sql<{ article_id: string; direction: "bullish" | "bearish" | "neutral"; confidence: number; drivers: string[] }[]>`
    SELECT p.article_id, m.direction, m.confidence, m.drivers
    FROM publications p JOIN market_sentiment m ON m.article_id = p.article_id
    WHERE p.selected AND p.visibility = 'public' AND p.article_id = ANY(${ids}::text[])`;
  return Object.fromEntries(rows.map((r) => [r.article_id, { direction: r.direction, confidence: Number(r.confidence), drivers: Array.isArray(r.drivers) ? r.drivers : [] }]));
}


export interface MacroPoint { day: string; value: number }

export async function macroSeriesPoints(series: string, limit = 200): Promise<MacroPoint[]> {
  const rows = await sql<{ day: string; value: number }[]>`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, value FROM market_macro
    WHERE series = ${series} ORDER BY day DESC LIMIT ${limit}`;
  return rows.reverse();
}
