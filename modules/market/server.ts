// The market module's backend: the quote poller, K-line maintenance, the evaluate loop and the daily
// snapshot as cron schedules, the paid source declared for budgets and alerts, the module's model
// steps, retention and the quote-staleness alert. Registered via site/modules/server.ts.
import { sql } from "@aihot/backend/db";
import { defineServerModule } from "@aihot/backend/modules";
import type { Finding } from "@aihot/backend/notify/feishu";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { registerMarketRoutes } from "./api/http.ts";
import { marketAbilities } from "./backend/ability.ts";
import { refreshIntraday } from "./backend/candles.ts";
import { catchUpDaily, runDaily } from "./backend/daily.ts";
import { evaluate } from "./backend/evaluate.ts";
import { llmsLines } from "./backend/llms.ts";
import { refreshMacro } from "./backend/macro.ts";
import { runImpact } from "./backend/impact.ts";
import { PAID_SERVICE } from "./backend/providers/paid.ts";
import { MISSING_WINDOW_MINUTES, missingQuotes, POLLED, pollEquities, pollQuotes, quotesAgeMs } from "./backend/quotes.ts";
import { goldMarketBackground } from "./backend/score-context.ts";
import { runSentiment } from "./backend/sentiment.ts";
import { sentimentMarks } from "./backend/read.ts";
import { runTape } from "./backend/tape.ts";

/** A 1m/5m bar is worth a poll only while the metal trades; weekends and the CME break are quiet. */
export function goldOpen(now = new Date()): boolean {
  const date = beijingDate(now);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const hour = Number(beijingTime(now).slice(0, 2));
  if (weekday === 0) return false; // Sunday
  if (weekday === 6 && hour >= 6) return false; // Saturday after the close (Beijing)
  return true;
}

const collecting = () => process.env.COLLECT_ENABLED === "true";

export const marketServer = defineServerModule({
  name: "market",
  http: registerMarketRoutes,
  providers: {
    [PAID_SERVICE]: { name: "付费黄金行情", where: "modules/market（MARKET_DATA_PROVIDER）", stops: "预算熔断或密钥失效" },
  },
  models: {
    "market.sentiment": { label: "黄金新闻情绪（多空方向与置信度）", env: "MARKET_SENTIMENT_MODEL", purposes: ["market_sentiment"] },
    "market.commentary": { label: "关键点短评（触发后写一段中文点评）", env: "MARKET_COMMENTARY_MODEL", purposes: ["market_commentary"] },
  },
  schedules: [
    { name: "market.poll", cron: "* * * * *", missed: "skip", run: pollQuotes, when: collecting },
    // The tape (the last half hour against its norms) is read a minute after each poll: a jump is
    // worth telling while it is still happening, not at the next five-minute evaluation.
    { name: "market.tape", cron: "* * * * *", missed: "skip", run: runTape, when: collecting },
    // Gold ETFs and miners move only while the A-share and Hong Kong boards trade; the job stays
    // quiet outside those hours.
    { name: "market.equities", cron: "*/5 * * * *", missed: "skip", run: pollEquities, when: collecting },
    { name: "market.candles", cron: "*/5 * * * *", missed: "skip", run: refreshIntraday, when: collecting },
    { name: "market.evaluate", cron: "*/5 * * * *", missed: "skip", run: evaluate, when: collecting },
    { name: "market.sentiment", cron: "*/5 * * * *", missed: "skip", run: () => runSentiment(20), when: collecting },
    // What gold did after each classified report; comes back until its 4-hour horizon is reached.
    { name: "market.impact", cron: "*/15 * * * *", missed: "skip", run: () => runImpact(), when: collecting },
    { name: "market.macro", cron: "30 9 * * *", missed: "skip", run: refreshMacro, when: collecting },
    { name: "market.daily", cron: "0 7 * * *", missed: "once", run: runDaily, when: collecting },
    // Snapshots the 07:00 job took without their day's daily bars are replaced as soon as the source
    // answers for them; from five past the hour, so the two jobs never start together.
    { name: "market.dailyCatchUp", cron: "5-59/5 * * * *", missed: "skip", run: catchUpDaily, when: collecting },
  ],
  // Feed cards: whether the classifier reads a selected report as lifting or weighing on gold.
  cardMarks: (articleIds) => sentimentMarks(articleIds),
  // The score step's trusted market background: a big move's one-line flash is judged on its move.
  scoreContext: () => goldMarketBackground(),
  retention: async () => {
    const oneMinute = await sql`DELETE FROM market_candles WHERE bar = '1m' AND ts < now() - interval '7 days' RETURNING 1`;
    const fiveMinute = await sql`DELETE FROM market_candles WHERE bar = '5m' AND ts < now() - interval '90 days' RETURNING 1`;
    const advisories = await sql`DELETE FROM market_advisories WHERE occurred_at < now() - interval '180 days' RETURNING 1`;
    // The tape reads the last hour off the minute quotes; the 30 days of them are the raw material
    // the self-built 5-minute bars (market_bar5m) and the short-term statistics are built from.
    const ticks = await sql`DELETE FROM market_ticks WHERE ts < now() - interval '30 days' RETURNING 1`;
    // The tape log is the page's timeline of the day; a month of it also feeds the short-term statistics.
    const tapeLog = await sql`DELETE FROM market_tape_log WHERE ts < now() - interval '30 days' RETURNING 1`;
    // Sentiment rows for articles that are no longer public must not keep feeding the stance.
    const sentiment = await sql`
      DELETE FROM market_sentiment m
      USING publications p
      WHERE m.article_id = p.article_id AND (NOT p.selected OR p.visibility <> 'public') RETURNING 1`;
    return { marketCandlesDeleted: oneMinute.count + fiveMinute.count, marketTicksDeleted: ticks.count, marketTapeLogDeleted: tapeLog.count, marketAdvisoriesDeleted: advisories.count, marketSentimentDeleted: sentiment.count };
  },
  alerts: async () => [...(await quoteStalenessFinding()), ...(await missingQuoteFindings()), ...(await macroStalenessFinding())],
  agent: { abilities: marketAbilities },
  llms: () => llmsLines,
});

const STALE_MS = 10 * 60_000;

/** The owner hears once when polling stopped on a trading weekday, before the panels go visibly stale. */
async function quoteStalenessFinding(): Promise<Finding[]> {
  if (!goldOpen()) return [];
  const age = await quotesAgeMs();
  if (age === null || age < STALE_MS) return [];
  return [{
    key: "market-quotes-stale",
    level: "today",
    title: "黄金行情轮询停了",
    impact: "页面上的报价和关键点信号不再更新",
    heals: "轮询恢复后自动消失",
    action: "看 worker 的日志里 market.poll 最近的运行结果",
    detail: `market_quotes 最新的 fetched_at 距今约 ${Math.round(age / 60_000)} 分钟`,
  }];
}

/**
 * A symbol the minute poll keeps going without while the others come back: its source stopped
 * answering. The owner hears of it by name, once per symbol; a whole stalled table is the finding above.
 */
export async function missingQuoteFindings(now = new Date()): Promise<Finding[]> {
  if (!goldOpen(now)) return [];
  const missing = await missingQuotes(now);
  // Every symbol gone at once is the polling itself: the finding above says so, once.
  if (missing.length >= POLLED.length) return [];
  return missing.map(({ name, rounds }) => ({
    key: `market-quote-missing:${name}`,
    level: "today",
    title: `${name}的报价取不到了`,
    impact: `页面上${name}的价格停在最后一次取到的地方`,
    heals: "轮询重新带回它后自动消失",
    action: "看 worker 日志里 market.poll 最近的失败信息；这个品种没有备选源的话，加一个",
    detail: `最近 ${MISSING_WINDOW_MINUTES} 分钟的报价轮询里有 ${rounds} 轮没有带回${name}`,
  }));
}

const MACRO_STALE_DAYS = 4;

/** The macro feed is daily (COT weekly); a few days of silence means the fetch broke. */
async function macroStalenessFinding(): Promise<Finding[]> {
  const [row] = await sql<{ days: number | null }[]>`
    SELECT EXTRACT(EPOCH FROM (now() - max(fetched_at))) / 86400 AS days FROM market_macro`;
  const days = row?.days === null || row?.days === undefined ? null : Number(row.days);
  if (days === null || days < MACRO_STALE_DAYS) return [];
  return [{
    key: "market-macro-stale",
    level: "later",
    title: "宏观数据停更了",
    impact: "量化参考面板的实际利率与 COT 仓位不再更新",
    heals: "market.macro 任务恢复后自动消失",
    action: "看 worker 的日志里 market.macro 最近的运行结果",
    detail: `market_macro 最新的 fetched_at 距今约 ${Math.floor(days)} 天`,
  }];
}
