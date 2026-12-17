// The module's Agent abilities: one Markdown answer each for "what is the market doing" and
// "which key-point signals fired", served at /api/v1/agent/… and as MCP tools with the same text.
import { SITE } from "@aihot/site";
import { beijingDate, beijingStamp, beijingTime } from "@aihot/contracts/time";
import { z } from "zod";
import { latestFrames, latestQuotes, recentAdvisories, currentLevels, latestStance, latestTape, recentDrivers, type FrameRow, type StanceRow, type TapeRow } from "./read.ts";
import { macroSnapshot, type MacroSnapshot } from "./macro.ts";
import { stanceZh } from "./stance.ts";
import { FRAME_DEFS } from "./frames.ts";
import { currentSetups } from "./setups.ts";

const DISCLAIMER = "报价与关键点由规则自动计算，可能有延迟或错误，不构成投资建议。";

const signed = (value: number, digits = 2) => `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;

/** When a quote was taken: the clock, with its day when that is not today (a weekend leaves Friday's quotes in place). */
const quoteTakenAt = (quoteAt: Date) => (beijingDate(quoteAt) === beijingDate(new Date()) ? beijingTime(quoteAt) : beijingStamp(quoteAt));

function quoteText(q: { price: number; digits: number; changePercent: number | null; unit: string; delayed: boolean }, takenAt?: string): string {
  // The ETFs' and miners' quotes say when they are from: a source that refuses them leaves the older quote on show.
  const notes = [q.changePercent === null ? "" : `${signed(q.changePercent)}%`, takenAt ? `${takenAt} 报价` : ""].filter(Boolean).join("，");
  const mark = q.delayed ? "〔延迟〕" : "";
  return `${q.price.toFixed(q.digits)}${q.unit ? ` ${q.unit}` : ""}${notes ? `（${notes}）` : ""}${mark}`;
}

function quoteLine(q: { name: string; price: number; digits: number; changePercent: number | null; unit: string; delayed: boolean }, takenAt?: string): string {
  return `- ${q.name}：${quoteText(q, takenAt)}`;
}

/** 金银比、黄金ETF（含份额）与黄金股：金价旁边还有什么在交易。 */
function relatedLines(macro: MacroSnapshot, quotes: Awaited<ReturnType<typeof latestQuotes>>): string[] {
  const lines: string[] = [];
  if (macro.ratio) {
    const r = macro.ratio;
    lines.push("### 金银比", "", `${r.value.toFixed(2)}${r.changePercent !== null ? `（当日 ${signed(r.changePercent)}%）` : ""}${r.note ? `，${r.note}` : ""}。`);
  }
  const etfs = quotes.filter((q) => q.role === "etf");
  const stocks = quotes.filter((q) => q.role === "stock");
  if (etfs.length || stocks.length) {
    lines.push("", "### 黄金ETF与黄金股", "");
    for (const q of etfs) {
      const flow = macro.etfs.find((e) => e.symbol === q.symbol);
      lines.push(`- ${q.name}：${quoteText(q, quoteTakenAt(q.quoteAt))}${flow ? `；份额 ${flow.shares.toFixed(2)} 亿份${flow.changePercent !== null ? `（${flow.day} 较 ${flow.previousDay} ${signed(flow.changePercent)}%）` : ""}` : ""}`);
    }
    const moves = stocks.flatMap((q) => (q.changePercent === null ? [] : [q.changePercent]));
    if (moves.length) lines.push(`- 黄金股等权均值：${signed(moves.reduce((a, b) => a + b, 0) / moves.length)}%（${moves.length} 只）`);
    for (const q of stocks) lines.push(quoteLine(q, quoteTakenAt(q.quoteAt)));
  }
  return lines;
}

/** "盘面状态与方向背景"：先说最近半小时发生了什么、各周期各自的状态，再说日线上的方向。两者分开写，谁也不替谁发言。 */
function backgroundLines(tape: TapeRow | null, stance: StanceRow | null, frames: FrameRow[], setups: Awaited<ReturnType<typeof currentSetups>>): string[] {
  const lines: string[] = [];
  if (tape) {
    const facts = [`近 30 分钟 ${signed(tape.move30)}%`, `约为同时段常态的 ${Math.abs(tape.z30).toFixed(1)} 倍`];
    if (tape.move60 !== null) facts.push(`近 1 小时 ${signed(tape.move60)}%`);
    if (tape.rvol !== null) facts.push(`期金成交 ${tape.rvol.toFixed(1)} 倍常态`);
    lines.push(`盘面：${tape.stateLabel}（${facts.join("，")}），截至 ${beijingStamp(tape.asOf)}。表达的是正在发生什么，不是看多看空。`);
  }
  // Every frame judges its last six bars against its own norms; a frame without a record is left out.
  if (frames.length) lines.push(`多周期盘面：${frames.map((f) => `${f.label} ${f.stateLabel}（${FRAME_DEFS[f.frame].windowLabel} ${signed(f.move)}%）`).join("；")}。`);
  const fresh = setups.frames.flatMap((f) => f.signals.filter((s) => s.status === "new").map((s) => `${f.label} ${s.label}`));
  if (fresh.length) lines.push(`最新一根已收盘 K 线上出现的经典信号：${fresh.join("、")}。信号是对已走出行情的确认，不是对后面行情的判断。`);
  if (stance) lines.push(`方向背景：${stanceZh(stance.stance)}（日线口径，技术 ${stance.technical.toFixed(2)}，新闻情绪 ${stance.sentiment.toFixed(2)}，${stance.day}）。${stance.reasons.join("；")}。`);
  return lines;
}

/** "现在行情如何" 的完整回答：报价、关键位、盘面状态与方向背景、金银比与黄金ETF、今天的新闻驱动、最近的信号。 */
export async function marketAnswer(): Promise<string> {
  const [quotes, levels, stance, tape, frames, setups, advisories, drivers, macro] = await Promise.all([
    latestQuotes(), currentLevels("XAUUSD"), latestStance("XAUUSD"), latestTape("XAUUSD"), latestFrames("XAUUSD"), currentSetups("XAUUSD"), recentAdvisories(8), recentDrivers(24), macroSnapshot(),
  ]);
  const lines: string[] = [`## ${SITE.name}黄金行情（${beijingStamp(new Date())}）`, ""];
  if (!quotes.length) {
    lines.push("还没有报价数据。行情轮询可能尚未开始（COLLECT_ENABLED 关闭时不会采集）。", "", DISCLAIMER);
    return lines.join("\n");
  }
  lines.push("### 报价", "");
  const gold = quotes.filter((q) => q.role === "gold");
  // The ETFs and miners have their own section below.
  const rest = quotes.filter((q) => q.role === "domestic" || q.role === "driver");
  for (const q of [...gold, ...rest]) lines.push(quoteLine(q));
  if (levels.levels) {
    const l = levels.levels;
    lines.push("", "### 伦敦金现关键位", "");
    lines.push(`参考价 ${l.reference.toFixed(2)}。`);
    if (l.resistance.length) lines.push(`上方阻力：${l.resistance.map((r) => `${r.price.toFixed(2)}（${r.kind}）`).join("、")}。`);
    if (l.support.length) lines.push(`下方支撑：${l.support.map((s) => `${s.price.toFixed(2)}（${s.kind}）`).join("、")}。`);
    if (l.pivot !== null) lines.push(`今日枢轴点 ${l.pivot.toFixed(2)}。`);
  }
  const background = backgroundLines(tape, stance, frames, setups);
  if (background.length) lines.push("", "### 盘面状态与方向背景", "", ...background);
  const related = relatedLines(macro, quotes);
  if (related.length) lines.push("", ...related);
  const driversTotal = drivers.bullish + drivers.bearish + drivers.neutral;
  if (driversTotal > 0) {
    lines.push("", `### 今日新闻驱动（近 24 小时 ${driversTotal} 条）`, "");
    lines.push(`利多 ${drivers.bullish} · 利空 ${drivers.bearish} · 中性 ${drivers.neutral}。`);
  }
  if (advisories.length) {
    lines.push("", "### 最近的信号", "");
    for (const a of advisories) lines.push(`- ${beijingStamp(a.occurredAt)}：${a.title}${a.comment ? ` — ${a.comment}` : ""}`);
  }
  lines.push("", DISCLAIMER);
  return lines.join("\n");
}

/** "最近有什么关键点信号" 的回答。 */
export async function advisoriesAnswer(): Promise<string> {
  const items = await recentAdvisories(20);
  if (!items.length) {
    return [`## ${SITE.name}关键点信号`, "", "还没有触发过信号。触发条件：突破/跌破关键位、盘中半小时急涨急跌、单日大幅波动、均线交叉、RSI 极值、波动骤升等。", "", DISCLAIMER].join("\n");
  }
  const lines = [`## ${SITE.name}关键点信号（最近 ${items.length} 条）`, ""];
  for (const a of items) lines.push(`- ${beijingStamp(a.occurredAt)}：${a.title}${a.comment ? ` — ${a.comment}` : ""}`);
  lines.push("", DISCLAIMER);
  return lines.join("\n");
}

const MARKET_INPUT = z.object({});

export const marketAbilities = [
  {
    path: "/market",
    title: "黄金行情",
    ask: "现在金价多少、盘面怎么样、关键位在哪、日线方向如何",
    answer: marketAnswer,
    etagPrefix: "agent-market",
    cacheControl: "public, max-age=30, s-maxage=30, must-revalidate",
    mcp: {
      tool: "get_market",
      use: "for current gold quotes, key levels, the tape's state and the daily direction background",
      description: `Get current gold market quotes (XAU/USD spot, COMEX futures, London silver, domestic gold, USD index, US 10Y), the gold/silver ratio, A-share gold ETFs (with shares outstanding) and gold miners, today's key support/resistance levels, the tape's latest reading (what the last half hour did against its norms: calm, heightened or a jump) and the same reading on five time frames, the classic signals that just fired on them, and the daily direction background. Read-only market data; not investment advice.`,
      input: MARKET_INPUT,
      run: async () => ({ text: await marketAnswer(), structured: { quotes: await latestQuotes() } }),
    },
  },
  {
    path: "/market/advisories",
    title: "关键点信号",
    ask: "最近触发过哪些黄金关键点信号",
    answer: advisoriesAnswer,
    etagPrefix: "agent-market-advisories",
    cacheControl: "public, max-age=60, s-maxage=60, must-revalidate",
    mcp: {
      tool: "get_market_advisories",
      use: "for recent key-point advisories on gold",
      description: "List recent key-point advisories (breakouts, crosses, extremes) the site's rules fired on gold quotes, with the model's short comment when available. Not investment advice.",
      input: MARKET_INPUT,
      run: async () => ({ text: await advisoriesAnswer(), structured: { advisories: await recentAdvisories(20) } }),
    },
  },
];
