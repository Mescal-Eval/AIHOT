// The module's lines in /llms.txt: what Agents may poll and how often.
import type { LlmsLines } from "@aihot/backend/modules";

export const llmsLines: LlmsLines = {
  api: [
    "GET /api/v1/market/quotes — 最新一批报价（伦敦金现、COMEX 期金、伦敦银现、沪金主连、黄金9999、美元指数、美债10年、美元/人民币，以及黄金ETF与黄金股——后两者只在 A 股、港股交易时段更新），含时间戳与延迟标记。",
    "GET /api/v1/market/candles?symbol=&interval=1m|5m|15m|60m|4h|1d|1w&limit= — K 线，OHLCV 齐全（东财口径，按北京时间切分；60 分钟与 4 小时由站内 5 分钟线聚合留存）。",
    "GET /api/v1/market/levels?symbol= — 最近一天的关键位（上方阻力、下方支撑、今日枢轴点）。",
    "GET /api/v1/market/advisories?limit=&since=&symbol= — 最近触发过的关键点信号（含盘中半小时急涨急跌的突发信号），带触发时间、方向与强度。",
    "GET /api/v1/market/stance?symbol= — 盘面状态与方向背景，两者分开给。tape：伦敦金现最近 30 分钟与 1 小时的涨跌、相对北京同时段常态的倍数、期金放量倍数，状态为 calm（平静）/ active（波动放大）/ jump（突发，带方向），每分钟读一次；其他品种为 null。frames：同一读法在五个周期上的结果（5m/15m/60m/4h/1d，各看最近 6 根 K 线，对照各自周期的常态），记录不够的周期不出现。timeline：当天（北京时间）盘面状态的时间段列表，变盘时刻一目了然。stance：日线口径的方向背景（技术 + 新闻情绪）、理由与读取时间，盘中每 5 分钟刷新。",
    "GET /api/v1/market/setups?symbol= — 经典信号表（均线金叉死叉、MACD 转向、突破前 20 根高低点、RSI 超买超卖、布林带上下轨、KDJ 金叉死叉）在五个周期上的当前状态（刚触发 / 持续中），以及每个信号在该周期的实测：信号后一段时间内收盘落在信号方向的比例、任意 K 线的常态比例与样本数，实测每晚重算一次；只有伦敦金现有。",
    "GET /api/v1/market/drivers?hours= — 近几小时入选新闻的利多/利空分类与驱动短语。",
    "GET /api/v1/market/impact?article= — 某篇入选新闻发布后 15 分钟、1 小时、4 小时的金价变动，以及方向是否兑现。",
    "GET /api/v1/market/performance?days= — 突破/跌破信号的历史命中率复盘。",
    "GET /api/v1/market/macro — 宏观锚、资金与日历：10 年实际利率、盈亏通胀（FRED）、CFTC 管理基金净多头（近一年分位）、沪金溢价、金银比（近一年分位）、黄金ETF 份额、接下来的宏观事件（北京时间）。",
    "GET /api/v1/market/daily/{date} — 某个北京时间日历日的日报行情块：前一交易日伦敦金与沪金的开高低收与涨跌、前一日的推送级信号（含盘中突发）与入选新闻多空计数、当日的关键位快照与方向背景、出版时还没发生的宏观事件。",
    "GET /feed/market.xml — 关键点信号（含盘中突发）的 RSS。",
  ],
  pace: [
    "报价约每分钟更新一次（配置了付费源时伦敦金现更勤），盘面读数随之每分钟一变；黄金ETF与黄金股每 5 分钟一次，且只在 A 股、港股交易时段。每 5 分钟补一次 K 线并重估关键点信号。",
    "关键位与黄金ETF 份额每天 07:00（北京时间）出一次快照；宏观数据每天 09:30 更新（COT 周报每周五发布后入库）；经典信号的实测每晚随日线重算。",
  ],
  pages: ["/market —— 行情面板：报价、K 线、关键位、五个周期并列的盘面状态（平静 / 波动放大 / 突发，与图表所选周期联动）、经典信号与实测、方向背景、宏观锚、金银比、黄金ETF与黄金股。"],
};
