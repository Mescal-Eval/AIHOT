// The module's Agent abilities: one Markdown answer each for "what is the market doing" and
// "which key-point signals fired", served at /api/v1/agent/… and as MCP tools with the same text.
import { SITE } from "@aihot/site";
import { beijingStamp } from "@aihot/contracts/time";
import { z } from "zod";
import { latestQuotes, recentAdvisories, currentLevels, latestStance, recentDrivers } from "./read.ts";
import { stanceZh } from "./stance.ts";

const DISCLAIMER = "报价与关键点由规则自动计算，可能有延迟或错误，不构成投资建议。";

function quoteLine(q: { name: string; price: number; digits: number; changePercent: number | null; unit: string; delayed: boolean }): string {
  const change = q.changePercent === null ? "" : `（${q.changePercent > 0 ? "+" : ""}${q.changePercent.toFixed(2)}%）`;
  const mark = q.delayed ? "〔延迟〕" : "";
  return `- ${q.name}：${q.price.toFixed(q.digits)}${q.unit ? ` ${q.unit}` : ""}${change}${mark}`;
}

/** "现在行情如何" 的完整回答：报价、关键位、倾向、今天的新闻驱动、最近的信号。 */
export async function marketAnswer(): Promise<string> {
  const [quotes, levels, stance, advisories, drivers] = await Promise.all([
    latestQuotes(), currentLevels("XAUUSD"), latestStance("XAUUSD"), recentAdvisories(8), recentDrivers(24),
  ]);
  const lines: string[] = [`## ${SITE.name}黄金行情（${beijingStamp(new Date())}）`, ""];
  if (!quotes.length) {
    lines.push("还没有报价数据。行情轮询可能尚未开始（COLLECT_ENABLED 关闭时不会采集）。", "", DISCLAIMER);
    return lines.join("\n");
  }
  lines.push("### 报价", "");
  const gold = quotes.filter((q) => q.role === "gold");
  const rest = quotes.filter((q) => q.role !== "gold");
  for (const q of [...gold, ...rest]) lines.push(quoteLine(q));
  if (levels.levels) {
    const l = levels.levels;
    lines.push("", "### 伦敦金现关键位", "");
    lines.push(`参考价 ${l.reference.toFixed(2)}。`);
    if (l.resistance.length) lines.push(`上方阻力：${l.resistance.map((r) => `${r.price.toFixed(2)}（${r.kind}）`).join("、")}。`);
    if (l.support.length) lines.push(`下方支撑：${l.support.map((s) => `${s.price.toFixed(2)}（${s.kind}）`).join("、")}。`);
    if (l.pivot !== null) lines.push(`今日枢轴点 ${l.pivot.toFixed(2)}。`);
  }
  if (stance) {
    lines.push("", "### 综合倾向", "");
    lines.push(`${stance.day}：${stanceZh(stance.stance)}（技术 ${stance.technical.toFixed(2)}，新闻情绪 ${stance.sentiment.toFixed(2)}）。${stance.reasons.join("；")}。`);
  }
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
    return [`## ${SITE.name}关键点信号`, "", "还没有触发过信号。触发条件：突破/跌破关键位、均线交叉、RSI 极值、波动骤升、单日大幅波动等。", "", DISCLAIMER].join("\n");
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
    ask: "现在金价多少、关键位在哪、什么倾向",
    answer: marketAnswer,
    etagPrefix: "agent-market",
    cacheControl: "public, max-age=30, s-maxage=30, must-revalidate",
    mcp: {
      tool: "get_market",
      use: "for current gold quotes, key levels and the day's stance",
      description: `Get current gold market quotes (XAU/USD spot, COMEX futures, domestic gold, USD index, US 10Y), today's key support/resistance levels and the rule-based stance. Read-only market data; not investment advice.`,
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
