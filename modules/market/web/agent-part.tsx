// The market module's part of the Agent page: its rows in the API panel's table and the RSS panel's
// note, plus a short lead on what the market answers give an Agent.
import type { AgentPart } from "@aihot/web/modules";

const part: AgentPart = {
  api: {
    group: "行情与信号",
    rows: [
      ["/api/v1/market/quotes", "最新一批黄金与驱动品种报价（含延迟标记）", "15 秒一变，按 s-maxage 轮询"],
      ["/api/v1/market/levels?symbol=XAUUSD", "当日关键位：阻力、支撑、枢轴点", "每天 07:00 更新"],
      ["/api/v1/market/advisories?limit=20", "最近触发过的关键点信号（含盘中突发）", "几分钟内可能新增，突发一分钟内"],
      ["/api/v1/market/stance?symbol=XAUUSD", "盘面状态（平静 / 波动放大 / 突发）与方向背景（技术 + 新闻情绪）", "盘面每分钟、背景盘中每 5 分钟"],
    ],
  },
  rssLead: ["黄金关键点信号（含盘中突发）的订阅在 /feed/market.xml"],
  resources: [
    ["/api/v1/agent/market", "行情总览", "报价、关键位、盘面状态、方向背景与最近信号的 Markdown 回答"],
  ],
};

export default part;
