// The classic signals, read on every time frame, and what each has actually been worth on gold.
// A signal is the market confirming a move it has already made: the five bars before a cross, a
// MACD turn or a breakout are with it nine times in ten. Whether a further move follows is a
// separate question, answered here from the site's own record: after the signal, did the price
// close on the signal's side within the frame's horizon (hours, up to the next day on the daily
// frame), against the same reading on any bar. The page shows both, the state and the record.
// Display only: nothing here announces, comments or pushes.
import { sql } from "@aihot/backend/db";
import { beijingAt, beijingDate } from "@aihot/contracts/time";
import { frameBars, lastFrameBars, type Bar } from "./candles.ts";
import { FRAME_DEFS, FRAMES, type Frame } from "./frames.ts";
import { atrSeries, bollingerSeries, kdjSeries, macdHistogramSeries, rsiSeries, smaSeries } from "./indicators.ts";
import { RESEARCH_LABEL, researchBars } from "./research.ts";
import { TAPE_SYMBOL } from "./symbols.ts";

export type Direction = "up" | "down";

/** Every series the signals read is defined by this bar: the 20-bar average, the slowest of them, and MACD's signal line. */
export const WARMUP_BARS = 60;
/** Bars the states are read on, counted back from the newest closed one: the warm-up, and the stretch a signal is followed back over. */
const STATUS_BARS = 200;
/** Fewer signals than this say nothing about the signal: the page calls the record thin. */
export const MIN_SAMPLES = 30;
const RSI_OVERBOUGHT = 70;
const RSI_OVERSOLD = 30;
const BREAKOUT_BARS = 20;

export interface SetupDef {
  key: string;
  label: string;
  /** The indicator the page groups the signals under. */
  group: string;
  /** The side the signal points to: a cross or a breakout points with the move; an overbought reading points down. */
  direction: Direction;
  /** What the page calls the signal while it still holds. */
  holdingLabel: string;
}

export const SETUPS: readonly SetupDef[] = [
  { key: "ma_cross_up", label: "均线金叉", group: "均线", direction: "up", holdingLabel: "短均线在长均线上方" },
  { key: "ma_cross_down", label: "均线死叉", group: "均线", direction: "down", holdingLabel: "短均线在长均线下方" },
  { key: "macd_turn_up", label: "MACD 转正", group: "MACD", direction: "up", holdingLabel: "柱状图为正" },
  { key: "macd_turn_down", label: "MACD 转负", group: "MACD", direction: "down", holdingLabel: "柱状图为负" },
  { key: "breakout_up", label: "上破 20 根高点", group: "突破", direction: "up", holdingLabel: "仍在前高上方" },
  { key: "breakout_down", label: "跌破 20 根低点", group: "突破", direction: "down", holdingLabel: "仍在前低下方" },
  { key: "rsi_overbought", label: "RSI 超买", group: "RSI", direction: "down", holdingLabel: "仍在超买区" },
  { key: "rsi_oversold", label: "RSI 超卖", group: "RSI", direction: "up", holdingLabel: "仍在超卖区" },
  { key: "bollinger_up", label: "突破布林上轨", group: "布林带", direction: "up", holdingLabel: "仍在上轨外" },
  { key: "bollinger_down", label: "跌破布林下轨", group: "布林带", direction: "down", holdingLabel: "仍在下轨外" },
  { key: "kdj_cross_up", label: "KDJ 金叉", group: "KDJ", direction: "up", holdingLabel: "K 线在 D 线上方" },
  { key: "kdj_cross_down", label: "KDJ 死叉", group: "KDJ", direction: "down", holdingLabel: "K 线在 D 线下方" },
];

interface Signal {
  def: SetupDef;
  /** Whether the signal fired on bar `i`. */
  fired: (i: number) => boolean;
  /** Whether the signal that fired on bar `event` still holds on bar `at`. */
  holds: (event: number, at: number) => boolean;
}

/** The twelve signals over one series of closed bars. */
function signals(bars: Bar[]): Signal[] {
  const closes = bars.map((b) => b.close);
  const ma5 = smaSeries(closes, 5);
  const ma20 = smaSeries(closes, 20);
  const histogram = macdHistogramSeries(closes);
  const rsi = rsiSeries(closes);
  const bands = bollingerSeries(closes);
  const kdj = kdjSeries(bars);
  const high = (i: number) => Math.max(...bars.slice(i - BREAKOUT_BARS, i).map((b) => b.high));
  const low = (i: number) => Math.min(...bars.slice(i - BREAKOUT_BARS, i).map((b) => b.low));
  const def = (key: string) => SETUPS.find((s) => s.key === key)!;
  return [
    { def: def("ma_cross_up"), fired: (i) => ma5[i - 1]! <= ma20[i - 1]! && ma5[i]! > ma20[i]!, holds: (_e, at) => ma5[at]! > ma20[at]! },
    { def: def("ma_cross_down"), fired: (i) => ma5[i - 1]! >= ma20[i - 1]! && ma5[i]! < ma20[i]!, holds: (_e, at) => ma5[at]! < ma20[at]! },
    { def: def("macd_turn_up"), fired: (i) => histogram[i - 1]! <= 0 && histogram[i]! > 0, holds: (_e, at) => histogram[at]! > 0 },
    { def: def("macd_turn_down"), fired: (i) => histogram[i - 1]! >= 0 && histogram[i]! < 0, holds: (_e, at) => histogram[at]! < 0 },
    { def: def("breakout_up"), fired: (i) => closes[i]! > high(i) && closes[i - 1]! <= high(i - 1), holds: (event, at) => closes[at]! > high(event) },
    { def: def("breakout_down"), fired: (i) => closes[i]! < low(i) && closes[i - 1]! >= low(i - 1), holds: (event, at) => closes[at]! < low(event) },
    { def: def("rsi_overbought"), fired: (i) => rsi[i - 1]! < RSI_OVERBOUGHT && rsi[i]! >= RSI_OVERBOUGHT, holds: (_e, at) => rsi[at]! >= RSI_OVERBOUGHT },
    { def: def("rsi_oversold"), fired: (i) => rsi[i - 1]! > RSI_OVERSOLD && rsi[i]! <= RSI_OVERSOLD, holds: (_e, at) => rsi[at]! <= RSI_OVERSOLD },
    { def: def("bollinger_up"), fired: (i) => closes[i]! > bands[i]!.upper && closes[i - 1]! <= bands[i - 1]!.upper, holds: (_e, at) => closes[at]! > bands[at]!.upper },
    { def: def("bollinger_down"), fired: (i) => closes[i]! < bands[i]!.lower && closes[i - 1]! >= bands[i - 1]!.lower, holds: (_e, at) => closes[at]! < bands[at]!.lower },
    { def: def("kdj_cross_up"), fired: (i) => kdj[i - 1]!.k <= kdj[i - 1]!.d && kdj[i]!.k > kdj[i]!.d, holds: (_e, at) => kdj[at]!.k > kdj[at]!.d },
    { def: def("kdj_cross_down"), fired: (i) => kdj[i - 1]!.k >= kdj[i - 1]!.d && kdj[i]!.k < kdj[i]!.d, holds: (_e, at) => kdj[at]!.k < kdj[at]!.d },
  ];
}

export interface SignalState {
  setup: string;
  label: string;
  group: string;
  direction: Direction;
  holdingLabel: string;
  /** "new": fired on the newest closed bar; "holding": fired earlier and still holds; null otherwise. */
  status: "new" | "holding" | null;
  /** Closed bars since the signal fired. */
  barsSince: number | null;
  /** Where the signal that still holds fired. */
  since: Date | null;
}

/** The state of every signal on one series of closed bars, oldest first. */
export function setupStates(bars: Bar[]): SignalState[] {
  const last = bars.length - 1;
  return signals(bars).map((signal) => {
    let event = -1;
    // The newest firing is followed back to where it is defined on both of its bars (a breakout's
    // twenty before the bar before), not only over the warm-up: a trend that turned before it is
    // still on, and its age is still its age.
    for (let i = last; i > BREAKOUT_BARS; i--) {
      if (signal.fired(i)) { event = i; break; }
    }
    // A signal holds only if it has held on every bar since it fired.
    const holding = event >= 0 && bars.slice(event).every((_b, at) => signal.holds(event, event + at));
    return {
      setup: signal.def.key, label: signal.def.label, group: signal.def.group, direction: signal.def.direction, holdingLabel: signal.def.holdingLabel,
      status: holding ? (event === last ? "new" : "holding") : null,
      barsSince: holding ? last - event : null,
      since: holding ? bars[event]!.ts : null,
    };
  });
}

export interface SetupStats {
  /** How many times the signal fired. */
  samples: number;
  /** Percent of the signals after which the close `horizon` bars later stood on the signal's side. */
  hit: number | null;
  /** The same reading on every bar. */
  base: number | null;
  /** Percent of the signals after which the price first travelled one ATR with the signal, before one against. */
  leg: number | null;
  legBase: number | null;
  /** Percent of the signals that fired with the five bars before them already on their side. */
  pre: number | null;
}

const rate = (values: Array<boolean | null>): number | null => {
  const judged = values.filter((v): v is boolean => v !== null);
  return judged.length ? (judged.filter(Boolean).length / judged.length) * 100 : null;
};
const round = (value: number | null): number | null => (value === null ? null : Math.round(value * 100) / 100);
const sign = (direction: Direction) => (direction === "up" ? 1 : -1);

/** What every signal has been worth on one series of closed bars, keyed by its key. */
export function setupStats(bars: Bar[], horizon: number): Record<string, SetupStats> {
  const atr = atrSeries(bars);
  const closes = bars.map((b) => b.close);
  // A bar is judged once the indicators are defined at it and the whole horizon is stored after it.
  const judged: number[] = [];
  for (let i = WARMUP_BARS; i + horizon < bars.length; i++) judged.push(i);
  const closedOnSide = (i: number, direction: Direction): boolean => (closes[i + horizon]! - closes[i]!) * sign(direction) > 0;
  const legFirst = (i: number, direction: Direction): boolean | null => {
    const unit = atr[i];
    if (!(unit! > 0)) return null;
    for (let j = i + 1; j <= i + horizon; j++) {
      const withSignal = direction === "up" ? bars[j]!.high - closes[i]! : closes[i]! - bars[j]!.low;
      const against = direction === "up" ? closes[i]! - bars[j]!.low : bars[j]!.high - closes[i]!;
      // A bar that travels the unit both ways cannot be read: the record does not say which came first.
      if (withSignal >= unit! && against >= unit!) return false;
      if (withSignal >= unit!) return true;
      if (against >= unit!) return false;
    }
    return false;
  };
  const side = (direction: Direction) => ({
    base: rate(judged.map((i) => closedOnSide(i, direction))),
    legBase: rate(judged.map((i) => legFirst(i, direction))),
  });
  const sides = { up: side("up"), down: side("down") };
  return Object.fromEntries(signals(bars).map((signal) => {
    const { direction } = signal.def;
    const events = judged.filter((i) => signal.fired(i));
    return [signal.def.key, {
      samples: events.length,
      hit: rate(events.map((i) => closedOnSide(i, direction))),
      base: sides[direction].base,
      leg: rate(events.map((i) => legFirst(i, direction))),
      legBase: sides[direction].legBase,
      pre: rate(events.map((i) => (closes[i]! - closes[i - 5]!) * sign(direction) > 0)),
    }];
  }));
}

/** Standard errors a record's hit rate must stand off its base rate by before the page marks it. */
const EDGE_SPREADS = 3.2;

/**
 * Whether a record is thin, and whether its hit rate stands off its base rate. The page reads
 * sixty records at once (twelve signals on five frames): at two standard errors three of them stand
 * off by luck alone — on 2026-12-18 five did and none survived a correction for the sixty comparisons —
 * so a record is marked only at 3.2, where one false mark among the sixty has about a one-in-twelve chance.
 */
export function edgeOf(stats: { samples: number; hit: number | null; base: number | null }): { thin: boolean; edge: "above" | "below" | null } {
  if (stats.hit === null || stats.base === null || stats.samples < MIN_SAMPLES) return { thin: stats.samples < MIN_SAMPLES, edge: null };
  const standardError = Math.sqrt((stats.hit / 100) * (1 - stats.hit / 100) / stats.samples) * 100;
  const gap = stats.hit - stats.base;
  return { thin: false, edge: Math.abs(gap) > EDGE_SPREADS * standardError ? (gap > 0 ? "above" : "below") : null };
}

const OWN_LABEL = "伦敦金现（站内 K 线）";
const RESEARCH_FRAMES = ["60m", "4h"] as const;

/** Recomputes the record of every frame off the longest series stored: the site's own bars, or the imported research where it reaches further. Returns what each frame's record was read off. */
export async function refreshSetupStats(now = new Date()): Promise<Array<{ frame: Frame; source: string; bars: number }>> {
  const [own, imported] = await Promise.all([
    Promise.all(FRAMES.map((frame) => frameBars(TAPE_SYMBOL, frame, new Date(0)))),
    Promise.all(RESEARCH_FRAMES.map((frame) => researchBars(frame, new Date(0)))),
  ]);
  const rows: Array<Record<string, unknown>> = [];
  const read: Array<{ frame: Frame; source: string; bars: number }> = [];
  FRAMES.forEach((frame, index) => {
    const research = RESEARCH_FRAMES.findIndex((f) => f === frame);
    const importedSeries = research === -1 ? [] : imported[research]!;
    const ownSeries = own[index]!;
    const [series, source] = importedSeries.length > ownSeries.length ? [importedSeries, RESEARCH_LABEL] : [ownSeries, OWN_LABEL];
    const stats = setupStats(series, FRAME_DEFS[frame].horizonBars);
    read.push({ frame, source, bars: series.length });
    for (const [key, s] of Object.entries(stats)) {
      // A signal that never fired leaves no record to speak of.
      if (s.hit === null) continue;
      rows.push({
        symbol: TAPE_SYMBOL, frame, setup: key, direction: SETUPS.find((d) => d.key === key)!.direction,
        samples: s.samples, hit: round(s.hit), base: round(s.base), leg: round(s.leg), leg_base: round(s.legBase), pre: round(s.pre),
        horizon_bars: FRAME_DEFS[frame].horizonBars, source_label: source,
        first_ts: series[0]!.ts, last_ts: series.at(-1)!.ts, bars: series.length,
      });
    }
  });
  if (rows.length) {
    await sql`
      INSERT INTO market_setup_stats ${sql(rows)}
      ON CONFLICT (symbol, frame, setup) DO UPDATE SET direction = EXCLUDED.direction, samples = EXCLUDED.samples, hit = EXCLUDED.hit,
        base = EXCLUDED.base, leg = EXCLUDED.leg, leg_base = EXCLUDED.leg_base, pre = EXCLUDED.pre, horizon_bars = EXCLUDED.horizon_bars,
        source_label = EXCLUDED.source_label, first_ts = EXCLUDED.first_ts, last_ts = EXCLUDED.last_ts, bars = EXCLUDED.bars, computed_at = now()`;
  }
  return read;
}

export interface StoredStats {
  samples: number;
  hit: number;
  base: number;
  leg: number | null;
  legBase: number | null;
  pre: number | null;
  thin: boolean;
  edge: "above" | "below" | null;
}

export interface SetupsFrame {
  frame: Frame;
  label: string;
  horizonBars: number;
  horizonLabel: string;
  /** When the newest closed bar the states were read on closed (ISO; the client shows Beijing clocks). */
  lastBar: string;
  /** The series the record was read off, and its reach; null before the first nightly run. */
  source: { label: string; first: string; last: string; bars: number } | null;
  signals: Array<Omit<SignalState, "since"> & { since: string | null; stats: StoredStats | null }>;
}

/**
 * The signal table as the page shows it: every frame's signals with their state now and their
 * record. The states are read off the site's own closed bars; the record is the nightly one.
 * Frames with too few closed bars are left out; only London spot is read.
 */
export async function currentSetups(symbol: string, now = new Date()): Promise<{ symbol: string; frames: SetupsFrame[] }> {
  if (symbol !== TAPE_SYMBOL) return { symbol, frames: [] };
  const [stored, ...series] = await Promise.all([
    sql<{ frame: Frame; setup: string; samples: number; hit: number; base: number; leg: number | null; leg_base: number | null; pre: number | null; source_label: string; first_ts: Date; last_ts: Date; bars: number }[]>`
      SELECT frame, setup, samples, hit, base, leg, leg_base, pre, source_label, first_ts, last_ts, bars FROM market_setup_stats WHERE symbol = ${symbol}`,
    ...FRAMES.map((frame) => lastFrameBars(symbol, frame, STATUS_BARS, now)),
  ]);
  const frames: SetupsFrame[] = [];
  FRAMES.forEach((frame, at) => {
    const bars = series[at]!;
    if (bars.length < WARMUP_BARS + 2) return;
    const recorded = stored.filter((s) => s.frame === frame);
    const first = recorded[0];
    const last = bars.at(-1)!.ts;
    frames.push({
      frame, label: FRAME_DEFS[frame].label, horizonBars: FRAME_DEFS[frame].horizonBars, horizonLabel: FRAME_DEFS[frame].horizonLabel,
      // A daily bar is stamped at the midnight after its session; it closes, and is stored, at 07:00.
      lastBar: (frame === "1d" ? beijingAt(beijingDate(last), "07:00") : last).toISOString(),
      source: first ? { label: first.source_label, first: first.first_ts.toISOString(), last: first.last_ts.toISOString(), bars: first.bars } : null,
      signals: setupStates(bars).map(({ since, ...state }) => {
        const s = recorded.find((r) => r.setup === state.setup);
        return {
          ...state, since: since ? since.toISOString() : null,
          stats: s ? { samples: s.samples, hit: s.hit, base: s.base, leg: s.leg, legBase: s.leg_base, pre: s.pre, ...edgeOf(s) } : null,
        };
      }),
    });
  });
  return { symbol, frames };
}
