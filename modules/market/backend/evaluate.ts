// The evaluate task (every few minutes): run the rules on the gold symbols against the latest
// quotes, store what fires, let the model comment on the strong ones, and hand each to the content
// push (Feishu/DingTalk) with its own subject kind. A rule read off stored data (a daily bar, a
// macro data point) is the same news all day and fires once per data point; a live-price condition
// fires again only after the tape went back to rest. London spot and COMEX futures move together:
// futures carry no context-only signals, and the second of one event on the two is listed, not pushed.
// The tape's own minute task (tape.ts) announces its jumps through the same announce().
import { sql } from "@aihot/backend/db";
import { beijingDate } from "@aihot/contracts/time";
import { deliverContent } from "@aihot/backend/notify/deliver";
import { completeReceipt } from "@aihot/backend/providers/receipts";
import { dailyCandles, intradayCandles } from "./candles.ts";
import { recentHeadlines, writeComment, type CommentResult } from "./commentary.ts";
import { storeStance } from "./daily.ts";
import { keyLevels, type Level, type LevelSet } from "./levels.ts";
import { atr } from "./indicators.ts";
import { recentSentiment } from "./sentiment.ts";
import { stanceZh, buildStance } from "./stance.ts";
import { runRules, runMacroRules, reArmedSince, bigMoveThreshold, PUSH_RULES, type Advisory } from "./rules.ts";
import { computePremium } from "./macro.ts";
import { symbolDef } from "./symbols.ts";

const EVAL_SYMBOLS = ["XAUUSD", "GC"] as const;

/** How long a live-price rule stays quiet after it fired for one condition (rule, direction, level). */
const LIVE_COOLDOWN_MS = 60 * 60_000;
/** The tape read for the re-arm check, in 5-minute bars; a week is the most that is ever read. */
const TAPE_MAX_BARS = 7 * 288;

/** How long after one gold symbol reported an event its twin on the other counts as the same news. */
const TWIN_WINDOW_MS = 30 * 60_000;

/**
 * Whether `symbol` already reported the same event (rule, direction, variant) inside the twin
 * window. London spot and COMEX futures move together: the second of the pair is listed, not pushed.
 */
export async function twinFired(symbol: string, a: Pick<Advisory, "rule" | "direction" | "variant">, now: Date): Promise<boolean> {
  const [row] = await sql`
    SELECT 1 FROM market_advisories
    WHERE symbol = ${symbol} AND rule = ${a.rule} AND direction = ${a.direction}
      AND payload->>'variant' IS NOT DISTINCT FROM ${a.variant ?? null}
      AND occurred_at > ${new Date(now.getTime() - TWIN_WINDOW_MS)} AND occurred_at <= ${now}
    LIMIT 1`;
  return Boolean(row);
}

/**
 * When this exact condition last fired, if ever. The level is met at the precision the column
 * keeps (numeric(14,4)): the rules hold a mean or a pivot in full precision, and 3690.9519999999998
 * stored as 3690.9520 never matched itself, so a standing breakout was reported every hour.
 */
async function lastFired(symbol: string, a: Advisory): Promise<Date | null> {
  const [row] = await sql<{ occurred_at: Date }[]>`
    SELECT occurred_at FROM market_advisories
    WHERE symbol = ${symbol} AND rule = ${a.rule} AND direction = ${a.direction}
      AND level IS NOT DISTINCT FROM ${a.level === null ? null : Number(a.level.toFixed(4))}
      AND payload->>'variant' IS NOT DISTINCT FROM ${a.variant ?? null}
    ORDER BY occurred_at DESC LIMIT 1`;
  return row?.occurred_at ?? null;
}

/** The tape a resting test reads: today's open, the previous close, ATR, and what a big day is lately. */
interface Tape {
  open: number | null;
  previousClose: number | null;
  atr: number | null;
  bigDay: number;
}

/**
 * What "back at rest" means for a live-price condition, as a predicate on a 5-minute close: inside
 * the broken level again, or the move shrunk to half its trigger. null = no resting test applies.
 */
function atRest(a: Advisory, tape: Tape): ((close: number) => boolean) | null {
  switch (a.rule) {
    case "breakout":
    case "breakdown":
    case "boll_break":
      return a.level === null ? null : a.direction === "up" ? (c) => c < a.level! : (c) => c > a.level!;
    case "big_move":
      if (a.variant === "from_open") {
        return tape.open === null || tape.atr === null ? null : (c) => Math.abs(c - tape.open!) < tape.atr! * 0.4;
      }
      return tape.previousClose ? (c) => Math.abs(c / tape.previousClose! - 1) < tape.bigDay / 200 : null;
    default:
      return null;
  }
}

/** Claims the advisory: the first write under its dedupe key wins; null when it is already stored. */
async function saveAdvisory(symbol: string, a: Advisory, dedupe: string, now: Date): Promise<number | null> {
  const payload = a.variant ? { variant: a.variant } : {};
  const [row] = await sql<{ id: number }[]>`
    INSERT INTO market_advisories (symbol, rule, direction, strength, price, level, title, body, comment, payload, dedupe_key, occurred_at)
    VALUES (${symbol}, ${a.rule}, ${a.direction}, ${a.strength}, ${a.price}, ${a.level}, ${a.title}, ${a.body}, null,
            ${sql.json(payload)}, ${dedupe}, ${now})
    ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`;
  return row?.id ?? null;
}

/**
 * Stores the comment written for a claimed advisory, and where it came from; the receipt of the
 * answer is completed in the same write.
 */
async function storeComment(id: number, written: CommentResult): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`UPDATE market_advisories SET comment = ${written.text}, payload = payload || ${tx.json({ commentSource: written.source })} WHERE id = ${id}`;
    if (written.receiptId !== null) await completeReceipt(tx, written.receiptId);
  });
}

function pushCard(a: Advisory, symbolName: string, comment: string, strength: number) {
  const title = `${symbolName} ${a.title}`;
  return {
    schema: "2.0",
    config: { style: { text_size: { title: { default: "heading-3", pc: "heading-3", mobile: "heading-4" } } } },
    body: {
      elements: [
        { tag: "markdown", text_size: "title", content: `**${title}**` },
        { tag: "markdown", content: comment },
        { tag: "markdown", text_size: "notation", content: `<font color='grey'>强度 ${strength}/3 · 关键点信号由规则自动计算，不构成投资建议</font>` },
      ],
    },
  };
}

function pushDingtalk(a: Advisory, symbolName: string, comment: string, strength: number) {
  const title = `${symbolName} ${a.title}`;
  return {
    title,
    text: `### ${title}\n\n${comment}\n\n强度 ${strength}/3 · 关键点信号由规则自动计算，不构成投资建议`,
  };
}

/** What the model's comment on a fired advisory is written against. */
export interface AdvisoryContext {
  price: number;
  changePercent: number | null;
  resistance: Level[];
  support: Level[];
  /** The daily direction background, when one has been read. */
  stance: { word: string; reasons: string[] } | null;
  /** Recent selected headlines. Empty for a signal the news must not be tied to: a jump on the tape. */
  headlines: string[];
}

/**
 * Stores a fired advisory under its dedupe key — the row is claimed before anything is written for
 * it, so a rule read off stored data is commented once, when it is new — then has the model comment
 * on it when it is worth a push, and hands it to the content push. null when it is already stored.
 */
export async function announce(symbol: string, a: Advisory, dedupe: string, context: AdvisoryContext, now: Date): Promise<{ pushed: boolean } | null> {
  const def = symbolDef(symbol);
  const id = await saveAdvisory(symbol, a, dedupe, now);
  if (id === null) return null;
  // One event on both metals is one piece of news: whichever reported it first is commented and pushed.
  const twin = await twinFired(symbol === "XAUUSD" ? "GC" : "XAUUSD", a, now);
  let comment: string | null = null;
  if (a.strength >= 2 && !twin) {
    const written = await writeComment({
      symbol, symbolName: def?.name ?? symbol, unit: def?.unit ?? "", rule: a.rule, level: a.level,
      advisoryTitle: a.title, advisoryBody: a.body, direction: a.direction,
      price: context.price, changePercent: context.changePercent,
      resistance: context.resistance, support: context.support,
      stance: context.stance,
      recentNews: context.headlines,
    });
    comment = written.text;
    await storeComment(id, written);
  }
  let pushed = false;
  // Push discipline: only the rules on the whitelist are worth a ping (see PUSH_RULES); the
  // rest live on the page's signal list as context.
  if (a.strength >= 2 && !twin && PUSH_RULES.has(a.rule)) {
    const results = await deliverContent({
      subjectKind: "market_advisory",
      subjectId: `market:${id}`,
      dedupeKey: `market-advisory-${id}`,
      contentAt: now,
      card: pushCard(a, def?.name ?? symbol, comment ?? a.body, a.strength),
      dingtalk: pushDingtalk(a, def?.name ?? symbol, comment ?? a.body, a.strength),
    });
    pushed = results.some((r) => r.status === "sent");
  }
  return { pushed };
}

export interface EvaluateResult {
  fired: Array<{ symbol: string; rule: string; strength: number; pushed: boolean }>;
}

export async function evaluate(now = new Date()): Promise<EvaluateResult> {
  const fired: EvaluateResult["fired"] = [];
  const sentiment = await recentSentiment(72);
  const headlines = await recentHeadlines(5);
  const today = beijingDate(now.toISOString());
  for (const symbol of EVAL_SYMBOLS) {
    const def = symbolDef(symbol);
    if (!def) continue;
    const [quoteRow] = await sql<{ price: number; open: number | null; previous_close: number | null; change_percent: number | null; delayed: boolean }[]>`
      SELECT price, open, previous_close, change_percent, delayed FROM market_quotes WHERE symbol = ${symbol}`;
    if (!quoteRow) continue;
    const bars = await dailyCandles(symbol, undefined, now);
    const levels = keyLevels(symbol, today, bars, def.roundStep);
    if (!levels) continue;

    // The rules read the live quote against yesterday's levels/indicators.
    const dxyRow = symbol === "XAUUSD"
      ? (await sql<{ change_percent: number | null }[]>`SELECT change_percent FROM market_quotes WHERE symbol = 'DXY'`)[0]
      : undefined;
    const prevSnapshot = await previousIndicators(symbol);
    const advisories = [
      ...runRules({
        symbol, symbolName: def.name, quote: { symbol, price: quoteRow.price, open: quoteRow.open, high: null, low: null, previousClose: quoteRow.previous_close, quoteAt: now, sourceName: "db" },
        bars, levels, roundStep: def.roundStep, previous: prevSnapshot,
        dxy: dxyRow ? { changePercent: dxyRow.change_percent } : null,
      }),
      // Gold-specific macro signals run once per cycle, attached to the gold spot symbol only.
      ...(symbol === "XAUUSD" ? runMacroRules({ ...(await macroRuleInput(quoteRow.price)), premiumPercent: await shfePremiumPercent(), today }) : []),
    ];
    // The direction background follows the daily bar through the day (the 07:00 job stores the day's first reading).
    const stanceResult = buildStance(symbol, today, bars, levels, sentiment, now);
    const tape: Tape = { open: quoteRow.open, previousClose: quoteRow.previous_close, atr: atr(bars, 14), bigDay: bigMoveThreshold(bars.map((b) => b.close)) };
    for (const a of advisories) {
      // COMEX follows London spot tick for tick: signals that are only context are listed once, on the spot.
      if (symbol !== "XAUUSD" && a.strength < 2) continue;
      let dedupe: string;
      if (a.key !== null) {
        dedupe = `${symbol}:${a.key}`;
      } else {
        const last = await lastFired(symbol, a);
        if (last && last.getTime() > now.getTime() - LIVE_COOLDOWN_MS) continue;
        if (last) {
          const barsSince = Math.min(TAPE_MAX_BARS, Math.ceil((now.getTime() - last.getTime()) / 300_000) + 12);
          const rest = atRest(a, tape);
          if (rest && !(await reArmedSince(last, await intradayCandles(symbol, "5m", barsSince), rest))) continue;
        }
        dedupe = `${symbol}:${a.rule}:${a.direction}:${a.level !== null ? a.level.toFixed(0) : "x"}:${now.toISOString().slice(0, 13)}`;
      }
      const announced = await announce(symbol, a, dedupe, {
        price: quoteRow.price, changePercent: quoteRow.change_percent,
        resistance: levels.resistance, support: levels.support,
        stance: stanceResult ? { word: stanceZh(stanceResult.stance), reasons: stanceResult.reasons } : null,
        headlines,
      }, now);
      if (!announced) continue;
      fired.push({ symbol, rule: a.rule, strength: a.strength, pushed: announced.pushed });
    }
    if (symbol === "XAUUSD" && stanceResult) await storeStance(stanceResult);
  }
  return { fired };
}

/** 沪金对国际价的溢价%（报价缺失时 null）。 */
async function shfePremiumPercent(): Promise<number | null> {
  const rows = await sql<{ symbol: string; price: number }[]>`
    SELECT symbol, price FROM market_quotes WHERE symbol IN ('AU0', 'XAUUSD', 'USDCNY')`;
  const priceOf = (s: string) => rows.find((r) => r.symbol === s)?.price ?? 0;
  return computePremium(priceOf("AU0"), priceOf("XAUUSD"), priceOf("USDCNY"))?.percent ?? null;
}

/** Stored macro series for the macro rules (empty when the macro job has not run yet). */
async function macroRuleInput(price: number): Promise<{ cot: Array<{ day: string; value: number }>; realYield: Array<{ day: string; value: number }>; price: number }> {
  const rows = await sql<{ series: string; day: string; value: number }[]>`
    SELECT series, to_char(day, 'YYYY-MM-DD') AS day, value FROM market_macro
    WHERE series IN ('cot_gold_net_long', 'real_yield_10y') ORDER BY day`;
  return {
    cot: rows.filter((r) => r.series === "cot_gold_net_long").map((r) => ({ day: r.day, value: r.value })),
    realYield: rows.filter((r) => r.series === "real_yield_10y").map((r) => ({ day: r.day, value: r.value })),
    price,
  };
}

async function previousIndicators(symbol: string): Promise<{ rsi: number | null; histogram: number | null; realizedVol: number | null } | null> {
  const [row] = await sql<{ metrics: { rsi?: number | null; histogram?: number | null; realizedVol?: number | null } }[]>`
    SELECT metrics FROM market_indicators WHERE symbol = ${symbol} ORDER BY day DESC LIMIT 1`;
  return row ? { rsi: row.metrics.rsi ?? null, histogram: row.metrics.histogram ?? null, realizedVol: row.metrics.realizedVol ?? null } : null;
}

export type { LevelSet };
