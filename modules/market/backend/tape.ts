// The tape reading (the minute task): what gold is doing right now, on the intraday scale. The daily
// background (stance.ts) cannot see a half-hour break — its indicators close once a day — and the
// key-point rules judge a move by daily yardsticks, so the sharpest half hours of a week went by
// without one signal. Here the last half hour is judged three ways at once, because each alone
// misreads: a fixed threshold is deaf at night and noisy in the US session (the hours before dawn
// move a third of what the US morning moves), the hour's norm alone calls a 0.16% move at 06:00 a
// jump and misses 1% at 23:30, and futures volume alone spikes on the open. A jump says what
// happened, not what comes next: after the sharpest half hours the next four hours continued less
// often than they usually do.
//
// Two feeds, each for what it is good for. The norms come from the stored 5-minute bars, which hold
// the tape's history. The last half hour itself is measured between two quotes of the module's own
// minute record (market_ticks): a move needs only the price then and the price now, and the quote
// poll keeps running when the K-line source is down — only the volume confirmation waits on bars.
import { sql } from "@aihot/backend/db";
import { beijingTime } from "@aihot/contracts/time";
import { buildBars5m } from "./bar5m.ts";
import { intradayCandles } from "./candles.ts";
import { announce, type AdvisoryContext } from "./evaluate.ts";
import { recentEvents, type MacroEvent } from "./macro.ts";
import { latestStance, storedLevels } from "./read.ts";
import type { Advisory } from "./rules.ts";
import { symbolDef, TAPE_SYMBOL } from "./symbols.ts";

const MINUTE = 60_000;
const BAR_MS = 5 * MINUTE;
const MOVE_MINUTES = 30;
const HOUR_MINUTES = 60;

/** COMEX futures, which trade where the volume is, supply the volume. */
const VOLUME_SYMBOL = "GC";

/** Two trading weeks of 5-minute bars set the norms. */
export const TAPE_BASELINE_DAYS = 14;
/** Rows to read for that: the calendar days' bars, a few over. */
const BASELINE_BARS = TAPE_BASELINE_DAYS * 288 + 48;
/** Fewer baseline windows than a day's worth say nothing about what is normal. */
const MIN_WINDOWS = 288;
/** An hour needs this many windows of its own before its norm beats the whole tape's (about a week). */
const MIN_HOUR_WINDOWS = 48;
const MIN_HOUR_VOLUMES = 5;
/** The quote a move is measured from may be this late for its own moment (a missed poll or two); later and the window would silently stretch. */
const TICK_SLACK_MS = 3 * MINUTE;
/** Minutes of quotes read for one reading: the hour's move and some slack. */
const TICK_MINUTES = HOUR_MINUTES + 10;
/** Volume bars older than this behind the reading describe a half hour that is over. */
const VOLUME_FRESH_MS = 3 * BAR_MS;

/** A jump is never called under this half-hour move (in percent), whatever the hour: the norms before dawn are tiny. */
export const JUMP_FLOOR_PERCENT = 0.5;
/** Half-hour spreads of the hour's norm that make a move a jump on its own. */
export const JUMP_SPREADS = 4;
/** …or with fewer spreads, when futures trade this multiple of the hour's norm. */
export const JUMP_VOLUME_SPREADS = 3;
export const JUMP_VOLUME = 2;
/** How long one jump is the tape's state, and one event: while its half-hour window still holds it. */
export const JUMP_HOLD_MINUTES = 30;
/** A quote that stopped moving this long ago (the close, the CME break, a source down) describes no tape now. */
const STALE_MS = 10 * MINUTE;
/** A data release is the window a jump may belong to for this long after it is out. */
const DATA_WINDOW_MINUTES = 60;

export interface TapeBar {
  ts: Date;
  close: number;
  volume: number | null;
}

/** One stored price of the minute record (market_ticks). */
export interface Tick {
  ts: Date;
  price: number;
}

export interface TapeBaseline {
  /** The spread of half-hour returns that closed in each Beijing hour; an hour missing here is read against `pooledScale`. */
  hourScale: ReadonlyMap<number, number>;
  pooledScale: number;
  /** The size (|return|, percent) of the recent tape's top twentieth and top percentile of half-hour moves. */
  p95: number;
  p99: number;
  /** Futures volume of a half hour closing in each Beijing hour: the median. */
  hourVolume: ReadonlyMap<number, number>;
  pooledVolume: number | null;
}

export type TapeState = "calm" | "active" | "jump";
export type JumpDirection = "up" | "down";

export interface TapeReading {
  /** Percent over the last half hour, signed. */
  move30: number;
  /** Percent over the last hour; null when no quote from an hour back is stored. */
  move60: number | null;
  /** The half-hour move in spreads of its Beijing hour's norm. */
  z30: number;
  /** Futures volume of the last complete half hour against the hour's median; null without fresh futures volume. */
  rvol: number | null;
  /** Whether the move is among the recent tape's top percentile of half-hour moves. */
  size: boolean;
  /** Whether the jump test holds at this reading. */
  jump: boolean;
  state: TapeState;
}

export interface TapeJump {
  at: Date;
  direction: JumpDirection;
}

/** The value at fraction `p` of the sample, smallest first (the median of an even sample lies between its two middle values). */
function quantile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * p;
  const lower = Math.floor(at);
  const upper = Math.min(lower + 1, sorted.length - 1);
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (at - lower);
}

/**
 * The spread of a sample that a few huge values cannot stretch: the interquartile range, put on the
 * standard-deviation scale. A plain standard deviation is set by the jumps in it — the hour of a
 * 1.3% break read twice as wide the next day — and a median absolute deviation collapses to nothing
 * when half the sample sits on one value, as the quiet hours' unchanged half hours do.
 */
function robustScale(values: number[]): number {
  return (quantile(values, 0.75) - quantile(values, 0.25)) / 1.349;
}

const beijingHour = (instant: Date) => Number(beijingTime(instant).slice(0, 2));

/** Whether the `count` bars ending at index `last` follow one another five minutes apart. */
function consecutive(bars: TapeBar[], last: number, count: number): boolean {
  if (last - count + 1 < 0) return false;
  for (let i = last - count + 2; i <= last; i++) {
    if (bars[i]!.ts.getTime() - bars[i - 1]!.ts.getTime() !== BAR_MS) return false;
  }
  return true;
}

interface Sampled {
  value: number;
  hour: number;
}

/** Every complete half-hour move of a 5-minute series that closed by `before`: close to close six bars apart, nothing missing between. */
function halfHourMoves(bars: TapeBar[], before: Date): Sampled[] {
  const out: Sampled[] = [];
  for (let i = 6; i < bars.length; i++) {
    const closesAt = new Date(bars[i]!.ts.getTime() + BAR_MS);
    if (closesAt > before || !consecutive(bars, i, 7)) continue;
    out.push({ value: (bars[i]!.close / bars[i - 6]!.close - 1) * 100, hour: beijingHour(closesAt) });
  }
  return out;
}

/** Futures volume of every complete half hour: six consecutive bars that all carry a volume. */
function halfHourVolumes(bars: TapeBar[], before: Date): Sampled[] {
  const out: Sampled[] = [];
  for (let i = 5; i < bars.length; i++) {
    const closesAt = new Date(bars[i]!.ts.getTime() + BAR_MS);
    if (closesAt > before || !consecutive(bars, i, 6)) continue;
    const volumes = bars.slice(i - 5, i + 1).map((b) => b.volume);
    if (volumes.every((v) => v !== null)) out.push({ value: volumes.reduce((t, v) => t + v!, 0), hour: beijingHour(closesAt) });
  }
  return out;
}

function byHour(samples: Sampled[]): Map<number, Sampled[]> {
  const out = new Map<number, Sampled[]>();
  for (const s of samples) out.set(s.hour, [...(out.get(s.hour) ?? []), s]);
  return out;
}

/**
 * What is normal for this tape, from its own stored 5-minute bars: the spread of half-hour moves
 * per Beijing hour (an interquartile range, so the jumps in the history do not widen it), the size of the recent
 * tape's top twentieth and top percentile of moves, and the futures volume of a half hour per
 * hour. Nothing that closed after `before` counts, so the half hour being judged never shapes the
 * norm it is judged by. null when there is less than a day of moves to learn from.
 */
export function tapeBaseline(bars: TapeBar[], volumeBars: TapeBar[], before: Date): TapeBaseline | null {
  const moves = halfHourMoves(bars, before);
  if (moves.length < MIN_WINDOWS) return null;
  const pooledScale = robustScale(moves.map((m) => m.value));
  if (!(pooledScale > 0)) return null;
  const hourScale = new Map<number, number>();
  for (const [hour, sample] of byHour(moves)) {
    const scale = robustScale(sample.map((s) => s.value));
    if (sample.length >= MIN_HOUR_WINDOWS && scale > 0) hourScale.set(hour, scale);
  }
  const volumes = halfHourVolumes(volumeBars, before);
  const hourVolume = new Map<number, number>();
  for (const [hour, sample] of byHour(volumes)) {
    if (sample.length >= MIN_HOUR_VOLUMES) hourVolume.set(hour, quantile(sample.map((s) => s.value), 0.5));
  }
  const sizes = moves.map((m) => Math.abs(m.value));
  return {
    hourScale,
    pooledScale,
    p95: quantile(sizes, 0.95),
    p99: quantile(sizes, 0.99),
    hourVolume,
    pooledVolume: volumes.length ? quantile(volumes.map((v) => v.value), 0.5) : null,
  };
}

/**
 * The move from the last quote before the moment `minutes` ago to the price now. Only those two
 * prices matter, so a gap between them costs nothing; a base quote that is itself too old for its
 * moment (a closed market, a stalled source) does, and the move is not read.
 */
function moveSince(ticks: Tick[], price: number, at: Date, minutes: number): number | null {
  const cutoff = at.getTime() - minutes * MINUTE;
  for (let i = ticks.length - 1; i >= 0; i--) {
    const tick = ticks[i]!;
    if (tick.ts.getTime() > cutoff) continue;
    return cutoff - tick.ts.getTime() > TICK_SLACK_MS ? null : (price / tick.price - 1) * 100;
  }
  return null;
}

/** The last `count` complete bars, when they are consecutive and the newest of them is fresh at `at`. */
function completeTail(bars: TapeBar[], at: Date, count: number): TapeBar[] | null {
  const last = bars.at(-1);
  if (!last || at.getTime() - last.ts.getTime() > VOLUME_FRESH_MS) return null;
  const end = last.ts.getTime() + BAR_MS <= at.getTime() ? bars.length - 1 : bars.length - 2;
  if (end < count - 1 || !consecutive(bars, end, count)) return null;
  return bars.slice(end - count + 1, end + 1);
}

/**
 * One reading of the tape: the last half hour against the norms. null when there is no quote from
 * half an hour back to measure from.
 */
export function tapeReading(input: { ticks: Tick[]; price: number; at: Date; baseline: TapeBaseline; volumeBars: TapeBar[] }): TapeReading | null {
  const { ticks, price, at, baseline, volumeBars } = input;
  const move30 = moveSince(ticks, price, at, MOVE_MINUTES);
  if (move30 === null) return null;
  const move60 = moveSince(ticks, price, at, HOUR_MINUTES);
  const hour = beijingHour(at);
  const z30 = move30 / (baseline.hourScale.get(hour) ?? baseline.pooledScale);
  // Volume is confirmed by complete bars only: the bar still forming carries a partial count.
  const tail = completeTail(volumeBars, at, 6);
  const norm = baseline.hourVolume.get(hour) ?? baseline.pooledVolume;
  const rvol = tail && norm ? tail.reduce((total, b) => total + (b.volume ?? 0), 0) / norm : null;
  const size = Math.abs(move30) >= Math.max(JUMP_FLOOR_PERCENT, baseline.p99);
  const spreads = Math.abs(z30);
  const jump = size || (Math.abs(move30) >= JUMP_FLOOR_PERCENT && (spreads >= JUMP_SPREADS || (spreads >= JUMP_VOLUME_SPREADS && rvol !== null && rvol >= JUMP_VOLUME)));
  return { move30, move60, z30, rvol, size, jump, state: jump ? "jump" : Math.abs(move30) >= baseline.p95 ? "active" : "calm" };
}

/**
 * What the stored reading becomes after this one, and whether it starts a jump nobody has reported
 * yet. A jump holds for half an hour (its window still contains the move): the same direction is
 * not news twice inside that time, the other direction is a second event, and once the window is
 * past a jump-sized move is news again.
 */
export function nextTape(previous: TapeJump | null, reading: TapeReading, now: Date): { state: TapeState; jump: TapeJump | null; started: boolean } {
  const held = previous && now.getTime() - previous.at.getTime() <= JUMP_HOLD_MINUTES * MINUTE ? previous : null;
  if (!reading.jump) return { state: held ? "jump" : reading.state, jump: held, started: false };
  const direction: JumpDirection = reading.move30 > 0 ? "up" : "down";
  if (held && held.direction === direction) return { state: "jump", jump: held, started: false };
  return { state: "jump", jump: { at: now, direction }, started: true };
}

/** The lines a move from one price to another passed through, the end of the move first, at most three. */
export function crossedLevels(levels: { resistance: Array<{ price: number; kind: string }>; support: Array<{ price: number; kind: string }> }, from: number, to: number): Array<{ price: number; kind: string }> {
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  return [...levels.resistance, ...levels.support]
    .filter((l) => l.price > low && l.price < high)
    .sort((a, b) => Math.abs(a.price - to) - Math.abs(b.price - to))
    .slice(0, 3);
}

const signed = (value: number) => {
  const text = value.toFixed(2);
  return text === "-0.00" ? text.slice(1) : value > 0 ? `+${text}` : text;
};

/** The half hour before the one that moved, from the two published figures, so the three agree as printed. */
function earlierHalfHour(move30: number, move60: number): number {
  const published = (value: number) => Number(value.toFixed(2));
  return ((1 + published(move60) / 100) / (1 + published(move30) / 100) - 1) * 100;
}

/**
 * The advisory of a jump: what the tape did, how far it is from the hour's norm and from the recent
 * tape's size, what futures traded, which lines it passed and whether a data release had just come
 * out. Directions and facts only, like every signal: no trade words, no cause offered. What the
 * comment may restate is written here in full: asked to work out the earlier half hour or the volume
 * itself, the model got both wrong on real runs.
 */
export function jumpAdvisory(input: {
  symbolName: string;
  price: number;
  reading: TapeReading;
  /** The Beijing hour the move closed in. */
  hour: number;
  crossed: Array<{ price: number; kind: string }>;
  event: MacroEvent | null;
}): Advisory {
  const { symbolName, price, reading, hour, crossed, event } = input;
  const up = reading.move30 > 0;
  const size = Math.abs(reading.move30);
  const spreads = Math.abs(reading.z30);
  const overHour = reading.move60 === null ? "" : `（近 1 小时 ${signed(reading.move60)}%，其中更早半小时 ${signed(earlierHalfHour(reading.move30, reading.move60))}%）`;
  const parts = [`${symbolName}报 ${price.toFixed(2)}，近 30 分钟${up ? "上涨" : "下跌"} ${size.toFixed(2)}%${overHour}。`];
  const norms = [spreads >= JUMP_SPREADS ? `约为北京 ${hour} 点前后常态的 ${spreads.toFixed(1)} 倍` : `较北京 ${hour} 点前后常态放大 ${spreads.toFixed(1)} 倍`];
  if (reading.size) norms.push(`幅度进入近 ${TAPE_BASELINE_DAYS} 天半小时涨跌的前 1%`);
  parts.push(`${norms.join("，")}。`);
  // Futures volume is stated either way: a figure tells whether the move was confirmed, and "missing"
  // keeps a comment from inventing volume it was never given.
  parts.push(reading.rvol === null ? "COMEX 期金同期成交数据暂缺。" : `COMEX 期金同期成交约为常态的 ${reading.rvol.toFixed(1)} 倍。`);
  if (crossed.length) parts.push(`盘中${up ? "站上" : "跌破"}${crossed.map((l) => `${l.kind} ${l.price.toFixed(2)}`).join("、")}。`);
  if (event) parts.push(`处于${event.label}（${event.beijing.time}）发布后的数据窗口。`);
  return {
    rule: "jump", direction: up ? "up" : "down", strength: 3, price, level: null,
    title: `${symbolName}半小时急${up ? "涨" : "跌"} ${size.toFixed(2)}%`,
    body: parts.join(""),
    key: null,
  };
}

export interface TapeResult {
  /** Whether the tape could be read and stored this cycle. */
  read: boolean;
  /** Whether a jump nobody had reported was announced. */
  fired: boolean;
}

/** The jump the stored reading of one symbol is still on, if any. */
async function currentJump(symbol: string): Promise<TapeJump | null> {
  const [row] = await sql<{ jump_at: Date | null; jump_direction: JumpDirection | null }[]>`
    SELECT jump_at, jump_direction FROM market_tape WHERE symbol = ${symbol}`;
  return row?.jump_at && row.jump_direction ? { at: row.jump_at, direction: row.jump_direction } : null;
}

/**
 * The minute task: read the tape off the stored minute quotes, the latest quote and the norms,
 * store the reading, and announce a jump that is news. A quote that stopped moving describes no
 * tape: nothing is stored, and the page keeps showing the last reading with its own time.
 */
export async function runTape(now = new Date()): Promise<TapeResult> {
  // The research series rebuilds whatever the minute quotes hold, whether the quote is fresh or not.
  await buildBars5m(now);
  const still = { read: false, fired: false };
  const [[quote], ticks, bars, volumeBars] = await Promise.all([
    sql<{ price: number; change_percent: number | null; quote_at: Date }[]>`
      SELECT price, change_percent, quote_at FROM market_quotes WHERE symbol = ${TAPE_SYMBOL}`,
    sql<Tick[]>`SELECT ts, price FROM market_ticks WHERE symbol = ${TAPE_SYMBOL} AND ts > ${new Date(now.getTime() - TICK_MINUTES * MINUTE)} ORDER BY ts`,
    intradayCandles(TAPE_SYMBOL, "5m", BASELINE_BARS),
    intradayCandles(VOLUME_SYMBOL, "5m", BASELINE_BARS),
  ]);
  if (!quote || now.getTime() - quote.quote_at.getTime() > STALE_MS) return still;
  const baseline = tapeBaseline(bars, volumeBars, new Date(now.getTime() - MOVE_MINUTES * MINUTE));
  if (!baseline) return still;
  const price = Number(quote.price);
  const reading = tapeReading({ ticks, price, at: now, baseline, volumeBars });
  if (!reading) return still;
  const next = nextTape(await currentJump(TAPE_SYMBOL), reading, now);
  await sql`
    INSERT INTO market_tape (symbol, state, move30, move60, z30, rvol, jump_at, jump_direction, updated_at)
    VALUES (${TAPE_SYMBOL}, ${next.state}, ${reading.move30}, ${reading.move60}, ${reading.z30}, ${reading.rvol}, ${next.jump?.at ?? null}, ${next.jump?.direction ?? null}, ${now})
    ON CONFLICT (symbol) DO UPDATE SET state = EXCLUDED.state, move30 = EXCLUDED.move30, move60 = EXCLUDED.move60, z30 = EXCLUDED.z30,
      rvol = EXCLUDED.rvol, jump_at = EXCLUDED.jump_at, jump_direction = EXCLUDED.jump_direction, updated_at = EXCLUDED.updated_at`;
  if (!next.started) return { read: true, fired: false };
  const [stored, stance] = await Promise.all([storedLevels(TAPE_SYMBOL), latestStance(TAPE_SYMBOL)]);
  const advisory = jumpAdvisory({
    symbolName: symbolDef(TAPE_SYMBOL)?.name ?? TAPE_SYMBOL,
    price,
    reading,
    hour: beijingHour(now),
    crossed: stored.levels ? crossedLevels(stored.levels, price / (1 + reading.move30 / 100), price) : [],
    event: recentEvents(now, DATA_WINDOW_MINUTES)[0] ?? null,
  });
  const context: AdvisoryContext = {
    price,
    changePercent: quote.change_percent === null ? null : Number(quote.change_percent),
    resistance: stored.levels?.resistance ?? [],
    support: stored.levels?.support ?? [],
    stance: stance ? { word: stance.stanceLabel, reasons: stance.reasons } : null,
    // No headlines: the news lags the tape by close to an hour, and a comment must not hang a jump on whatever came in last.
    headlines: [],
  };
  await announce(TAPE_SYMBOL, advisory, `${TAPE_SYMBOL}:jump:${next.jump!.direction}:${now.toISOString()}`, context, now);
  return { read: true, fired: true };
}
