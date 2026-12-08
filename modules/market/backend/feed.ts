// The advisories RSS (https://…/feed/market.xml): the key-point signals as an RSS 2.0 channel,
// rendered here because publication/feeds.ts serves the news feeds from its own tables.
import { SITE } from "@aihot/site";
import { config } from "@aihot/backend/config";
import { recentAdvisories, latestQuotes, type AdvisoryRow } from "./read.ts";
import { symbolDef } from "./symbols.ts";

const escapeXml = (text: string) => text.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
const base = () => config.siteUrl;

const RULE_ZH: Record<string, string> = {
  breakout: "向上突破", breakdown: "向下跌破", ma_cross: "均线交叉", rsi_overbought: "超买",
  rsi_oversold: "超卖", vol_spike: "波动骤升", big_move: "大幅波动", near_level: "逼近关键位",
  dxy_divergence: "与美元同向", boll_break: "布林轨道", macd_turn: "动能转换", jump: "盘中突发",
};

export function advisoryTitle(a: AdvisoryRow): string {
  const def = symbolDef(a.symbol);
  return `[${def?.name ?? a.symbol}] ${a.title}`;
}

export function advisoryText(a: AdvisoryRow): string {
  return a.comment ?? a.body;
}

export async function marketFeed(limit = 30): Promise<string> {
  const [items, quotes] = await Promise.all([recentAdvisories(limit), latestQuotes()]);
  const xau = quotes.find((q) => q.symbol === "XAUUSD");
  const description = xau
    ? `${SITE.name} 黄金关键点信号。伦敦金现 ${xau.price.toFixed(xau.digits)}${xau.changePercent !== null ? `（${xau.changePercent > 0 ? "+" : ""}${xau.changePercent.toFixed(2)}%）` : ""}。由规则自动计算，不构成投资建议。`
    : `${SITE.name} 黄金关键点信号。由规则自动计算，不构成投资建议。`;
  const entries = items.map((a) => `    <item>
      <title>${escapeXml(advisoryTitle(a))}</title>
      <link>${escapeXml(`${base()}/market`)}</link>
      <guid isPermaLink="false">market-advisory-${a.id}</guid>
      <pubDate>${new Date(a.occurredAt.getTime()).toUTCString()}</pubDate>
      <description>${escapeXml(advisoryText(a))}</description>
      <category>${escapeXml(RULE_ZH[a.rule] ?? a.rule)}</category>
    </item>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml(`${SITE.name} 黄金关键点信号`)}</title>
    <link>${escapeXml(`${base()}/market`)}</link>
    <description>${escapeXml(description)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <ttl>5</ttl>
${entries}
  </channel>
</rss>
`;
}
