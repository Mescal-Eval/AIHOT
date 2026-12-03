// The evaluate task (every few minutes): run the rules on the gold symbols against the latest
// quotes, store what fires (deduplicated per rule+level+direction), let the model comment on the
// strong ones, and hand each to the content push (Feishu/DingTalk) with its own subject kind.
import { sql } from "@aihot/backend/db";
import { deliverContent } from "@aihot/backend/notify/deliver";
import { dailyCandles } from "./candles.ts";
import { recentHeadlines, writeComment } from "./commentary.ts";
import { keyLevels, type LevelSet } from "./levels.ts";
import { recentSentiment } from "./sentiment.ts";
import { stanceZh, buildStance } from "./stance.ts";
import { runRules, runMacroRules, PUSH_RULES, type Advisory } from "./rules.ts";
import { computePremium } from "./macro.ts";
import { symbolDef } from "./symbols.ts";

const EVAL_SYMBOLS = ["XAUUSD", "GC"] as const;

const hours = (n: number) => n * 3_600_000;

/** The same rule on the same symbol keeps quiet for this long after it fired. */
const COOLDOWN_MS: Record<string, number> = {
  near_level: hours(6),
  vol_spike: hours(12),
  big_move: hours(4),
  dxy_divergence: hours(8),
  shfe_premium: hours(12),
};

async function cooled(symbol: string, rule: string, now: Date): Promise<boolean> {
  const cooldown = COOLDOWN_MS[rule] ?? hours(1);
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*) AS n FROM market_advisories
    WHERE symbol = ${symbol} AND rule = ${rule} AND occurred_at > ${new Date(now.getTime() - cooldown)}`;
  return (row?.n ?? 0) === 0;
}

async function saveAdvisory(symbol: string, a: Advisory, comment: string | null, now: Date): Promise<number | null> {
  const dedupe = `${symbol}:${a.rule}:${a.direction}:${a.level !== null ? a.level.toFixed(0) : "x"}:${now.toISOString().slice(0, 13)}`;
  const [row] = await sql<{ id: number }[]>`
    INSERT INTO market_advisories (symbol, rule, direction, strength, price, level, title, body, comment, payload, dedupe_key, occurred_at)
    VALUES (${symbol}, ${a.rule}, ${a.direction}, ${a.strength}, ${a.price}, ${a.level}, ${a.title}, ${a.body}, ${comment},
            ${sql.json({})}, ${dedupe}, ${now})
    ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`;
  return row?.id ?? null;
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

export interface EvaluateResult {
  fired: Array<{ symbol: string; rule: string; strength: number; pushed: boolean }>;
}

export async function evaluate(now = new Date()): Promise<EvaluateResult> {
  const fired: EvaluateResult["fired"] = [];
  const sentiment = await recentSentiment(72);
  const headlines = await recentHeadlines(5);
  for (const symbol of EVAL_SYMBOLS) {
    const def = symbolDef(symbol);
    if (!def) continue;
    const [quoteRow] = await sql<{ price: number; open: number | null; previous_close: number | null; change_percent: number | null; delayed: boolean }[]>`
      SELECT price, open, previous_close, change_percent, delayed FROM market_quotes WHERE symbol = ${symbol}`;
    if (!quoteRow) continue;
    const bars = await dailyCandles(symbol);
    const levels = keyLevels(symbol, now.toISOString().slice(0, 10), bars, def.roundStep);
    if (!levels) continue;

    // The rules read the live quote against yesterday's levels/indicators.
    const dxyRow = symbol === "XAUUSD"
      ? (await sql<{ change_percent: number | null }[]>`SELECT change_percent FROM market_quotes WHERE symbol = 'DXY'`)[0]
      : undefined;
    const prevSnapshot = await previousIndicators(symbol);
    const advisories = [
      ...runRules({
        symbol, quote: { symbol, price: quoteRow.price, open: quoteRow.open, high: null, low: null, previousClose: quoteRow.previous_close, quoteAt: now, sourceName: "db" },
        bars, levels, roundStep: def.roundStep, previous: prevSnapshot,
        dxy: dxyRow ? { changePercent: dxyRow.change_percent } : null,
      }),
      // Gold-specific macro signals run once per cycle, attached to the gold spot symbol only.
      ...(symbol === "XAUUSD" ? runMacroRules({ ...(await macroRuleInput(quoteRow.price)), premiumPercent: await shfePremiumPercent() }) : []),
    ];
    for (const a of advisories) {
      if (!(await cooled(symbol, a.rule, now))) continue;
      const stanceResult = buildStance(symbol, now.toISOString().slice(0, 10), bars, levels, sentiment, now);
      let comment: string | null = null;
      if (a.strength >= 2) {
        comment = await writeComment({
          symbol, symbolName: def.name, unit: def.unit,
          advisoryTitle: a.title, advisoryBody: a.body, direction: a.direction,
          price: quoteRow.price, changePercent: quoteRow.change_percent,
          resistance: levels.resistance, support: levels.support,
          stance: stanceResult ? { word: stanceZh(stanceResult.stance), reasons: stanceResult.reasons } : null,
          recentNews: headlines,
        });
      }
      const id = await saveAdvisory(symbol, a, comment, now);
      if (id === null) continue;
      let pushed = false;
      // Push discipline: only the rules on the whitelist are worth a ping (see PUSH_RULES); the
      // rest live on the page's signal list as context.
      if (a.strength >= 2 && PUSH_RULES.has(a.rule)) {
        const results = await deliverContent({
          subjectKind: "market_advisory",
          subjectId: `market:${id}`,
          dedupeKey: `market-advisory-${id}`,
          contentAt: now,
          card: pushCard(a, def.name, comment ?? a.body, a.strength),
          dingtalk: pushDingtalk(a, def.name, comment ?? a.body, a.strength),
        });
        pushed = results.some((r) => r.status === "sent");
      }
      fired.push({ symbol, rule: a.rule, strength: a.strength, pushed });
    }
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
