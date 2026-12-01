// The module's lines in /llms.txt: what Agents may poll and how often.
import type { LlmsLines } from "@aihot/backend/modules";

export const llmsLines: LlmsLines = {
  api: [
    "GET /api/v1/market/quotes — 最新一批黄金与驱动品种的报价（伦敦金现、COMEX 期金、沪金、Au99.99、美元指数、美债10年、美元/人民币），含时间戳与延迟标记。",
    "GET /api/v1/market/candles?symbol=&interval=1m|5m|1d&limit= — K 线（东财口径，北京时间）。",
    "GET /api/v1/market/levels?symbol= — 当日关键位（阻力、支撑、枢轴点与均线）。",
    "GET /api/v1/market/advisories?limit=&since= — 最近触发过的关键点信号。",
    "GET /api/v1/market/stance?symbol= — 最近一天的综合倾向（技术 + 新闻情绪）与理由。",
  ],
  pace: [
    "报价约每分钟更新一次（配置了付费源时伦敦金现更勤）；每 5 分钟补一次 K 线并重估关键点信号。",
    "关键位与综合倾向每天 07:00（北京时间）出一次快照。",
  ],
  pages: ["/market —— 行情面板：报价、关键位、信号与倾向。"],
};
