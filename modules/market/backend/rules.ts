// Key-point rules: what counts as a moment worth telling the reader about. Pure functions from
// levels, indicators and quotes to advisories; strength 1 is context, 2 is worth a push, 3 is the
// day's headline. Advice wording rules: no 买入/卖出/目标价/止损 — directions only.
import { atr, bollinger, macd, rsi, realizedVol } from "./indicators.ts";
import type { DailyCandle } from "./candles.ts";
import type { LevelSet } from "./levels.ts";
import type { Quote } from "./providers/types.ts";

export interface RuleInput {
  symbol: string;
  quote: Quote;
  bars: DailyCandle[];
  levels: LevelSet;
  /** Nearest round number above/below, when the symbol has a step. */
  roundStep: number | null;
  /** Yesterday's stored indicator snapshot values the rules compare against (null on first run). */
  previous?: { rsi: number | null; histogram: number | null; realizedVol: number | null } | null;
  /** Driver quote (DXY) for the same-day divergence rule. */
  dxy?: { changePercent: number | null } | null;
}

export interface Advisory {
  rule: string;
  direction: "up" | "down" | "neutral";
  strength: 1 | 2 | 3;
  price: number;
  level: number | null;
  title: string;
  body: string;
}

/**
 * Rules whose advisories are worth a push (strength permitting). The rest fire as page context
 * only: near-level, MACD turns and band touches are the same lines any free chart draws — pushing
 * them reads as noise and drowns the events that matter (the user-facing bar for "参考价值").
 */
export const PUSH_RULES: ReadonlySet<string> = new Set(["breakout", "breakdown", "big_move", "cot_shift", "real_yield_jump", "dxy_divergence", "shfe_premium"]);

export interface SignalRecord { rule: string; direction: "up" | "down"; level: number | null; occurredAt: string }

export type SignalVerdict = "success" | "fail" | "pending";

/**
 * A breakout/breakdown signal stands when the third daily close after it is still beyond the
 * broken level; fewer than four future bars reads as pending and stays out of the rate.
 */
export function signalVerdict(signal: SignalRecord, bars: Array<{ ts: Date; close: number }>): SignalVerdict {
  const start = Date.parse(signal.occurredAt);
  const after = bars.filter((b) => b.ts.getTime() >= start - 12 * 3600_000);
  if (after.length < 4) return "pending";
  const up = signal.direction === "up";
  const day3 = after[3]!.close;
  const beyond = up ? day3 >= signal.level! : day3 <= signal.level!;
  return beyond ? "success" : "fail";
}

export interface SignalStat { rule: string; total: number; success: number; fail: number; pending: number; rate: number | null }

export function aggregateSignalPerformance(signals: SignalRecord[], bars: Array<{ ts: Date; close: number }>): SignalStat[] {
  const byRule = new Map<string, SignalStat>();
  for (const s of signals) {
    const stat = byRule.get(s.rule) ?? { rule: s.rule, total: 0, success: 0, fail: 0, pending: 0, rate: null };
    const verdict = signalVerdict(s, bars);
    stat.total++;
    if (verdict === "success") stat.success++;
    else if (verdict === "fail") stat.fail++;
    else stat.pending++;
    byRule.set(s.rule, stat);
  }
  return [...byRule.values()].map((s) => ({ ...s, rate: s.success + s.fail > 0 ? s.success / (s.success + s.fail) : null }));
}

export interface MacroRuleInput {
  /** Weekly COT series (day = Beijing Monday of the report), oldest first. */
  cot: Array<{ day: string; value: number }>;
  /** Daily 10-year real yield, oldest first. */
  realYield: Array<{ day: string; value: number }>;
  /** 沪金对国际价的溢价%（正=国内溢价），null = 任一报价缺失。 */
  premiumPercent: number | null;
  price: number;
}

/** Gold-specific macro signals: positioning shifts, real-rate jumps and the SHFE premium. */
export function runMacroRules(input: MacroRuleInput): Advisory[] {
  const out: Advisory[] = [];
  const cot = input.cot;
  if (cot.length >= 3) {
    const latest = cot.at(-1)!;
    const prev = cot.at(-2)!;
    const weekly = latest.value - prev.value;
    // A five-figure weekly swing is institutional repositioning, not drift.
    if (Math.abs(weekly) >= 10000) {
      const history = cot.slice(0, -1).map((p) => p.value);
      const below = history.filter((v) => v < latest.value).length;
      const pct = Math.round((below / Math.max(history.length, 1)) * 100);
      out.push({
        rule: "cot_shift", direction: weekly > 0 ? "up" : "down", strength: 2, price: input.price, level: null,
        title: `COT 基金净多头周变 ${weekly > 0 ? "+" : ""}${weekly.toLocaleString("en-US")} 手`,
        body: `COMEX 管理基金净多头最新为 ${latest.value.toLocaleString("en-US")} 手（${latest.day} 报告，覆盖周二仓位），较前周变化 ${weekly > 0 ? "+" : ""}${weekly.toLocaleString("en-US")} 手，处于近一年约 ${pct}% 分位。`,
      });
    }
  }
  if (input.premiumPercent !== null && Math.abs(input.premiumPercent) >= 1.5) {
    const high = input.premiumPercent > 0;
    out.push({
      rule: "shfe_premium", direction: high ? "up" : "down", strength: 2, price: input.price, level: null,
      title: `沪金${high ? "溢价" : "贴水"}扩大至 ${Math.abs(input.premiumPercent).toFixed(2)}%`,
      body: `沪金较国际价${high ? "溢价" : "贴水"} ${Math.abs(input.premiumPercent).toFixed(2)}%，${high ? "国内实物需求偏强，通常给内盘金价额外支撑" : "国内需求偏弱或供给充裕，内盘相对承压"}。`,
    });
  }
  const y = input.realYield;
  if (y.length >= 2) {
    const latest = y.at(-1)!;
    const prev = y.at(-2)!;
    const deltaBp = Math.round((latest.value - prev.value) * 100);
    if (Math.abs(deltaBp) >= 10) {
      out.push({
        rule: "real_yield_jump", direction: deltaBp > 0 ? "down" : "up", strength: 2, price: input.price, level: null,
        title: `10年实际利率单日${deltaBp > 0 ? "上行" : "下行"} ${Math.abs(deltaBp)}bp`,
        body: `实际利率收于 ${latest.value.toFixed(2)}%（${deltaBp > 0 ? "+" : ""}${deltaBp}bp）。实际利率是黄金定价的第一锚，单日十基点以上的跳动通常解释当日金价方向。`,
      });
    }
  }
  return out;
}

const PCT = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);

export function runRules(input: RuleInput): Advisory[] {
  const out: Advisory[] = [];
  const { symbol, quote, bars, levels } = input;
  const closes = bars.map((b) => b.close);
  const atr14 = atr(bars, 14);
  const rsi14 = rsi(closes);
  const macdV = macd(closes);
  const prevHistogram = macdV && closes.length > 30 ? macd(closes.slice(0, -1))?.histogram ?? null : null;
  const vol = realizedVol(closes);
  const prevVol = input.previous?.realizedVol ?? realizedVol(closes.slice(0, -1));
  const name = symbol;

  // 1/2. Breakout and breakdown of the nearest key level, with an ATR margin so a wick is not a call.
  if (atr14 !== null && levels.resistance.length) {
    const nearest = levels.resistance.at(-1)!;
    if (quote.price > nearest.price + atr14 * 0.15) {
      out.push({
        rule: "breakout", direction: "up", strength: 3, price: quote.price, level: nearest.price,
        title: `${name}突破${nearest.kind} ${nearest.price.toFixed(2)}`,
        body: `${name}报 ${quote.price.toFixed(2)}，站上${nearest.kind}（${nearest.price.toFixed(2)}）超过 0.15 倍 ATR。`,
      });
    }
  }
  if (atr14 !== null && levels.support.length) {
    const nearest = levels.support[0]!;
    if (quote.price < nearest.price - atr14 * 0.15) {
      out.push({
        rule: "breakdown", direction: "down", strength: 3, price: quote.price, level: nearest.price,
        title: `${name}跌破${nearest.kind} ${nearest.price.toFixed(2)}`,
        body: `${name}报 ${quote.price.toFixed(2)}，跌破${nearest.kind}（${nearest.price.toFixed(2)}）超过 0.15 倍 ATR。`,
      });
    }
  }

  // 3. Moving-average cross on the daily bars.
  const ma5 = (() => { const w = closes.slice(-5); return w.length === 5 ? w.reduce((t, v) => t + v, 0) / 5 : null; })();
  const ma20 = (() => { const w = closes.slice(-20); return w.length === 20 ? w.reduce((t, v) => t + v, 0) / 20 : null; })();
  const ma5Prev = (() => { const w = closes.slice(0, -1); const a = w.slice(-5), b = w.slice(-20); return a.length === 5 && b.length === 20 ? a.reduce((t, v) => t + v, 0) / 5 - b.reduce((t, v) => t + v, 0) / 20 : null; })();
  if (ma5 !== null && ma20 !== null && ma5Prev !== null) {
    const now = ma5 - ma20;
    if (now > 0 && ma5Prev <= 0) {
      out.push({ rule: "ma_cross", direction: "up", strength: 2, price: quote.price, level: ma20, title: `${name}日线金叉`, body: `5 日均线上穿 20 日均线，短线动能转强。` });
    }
    if (now < 0 && ma5Prev >= 0) {
      out.push({ rule: "ma_cross", direction: "down", strength: 2, price: quote.price, level: ma20, title: `${name}日线死叉`, body: `5 日均线下穿 20 日均线，短线动能转弱。` });
    }
  }

  // 4. RSI entering an extreme zone.
  if (rsi14 !== null) {
    const prevRsi = input.previous?.rsi ?? rsi(closes.slice(0, -1));
    if (rsi14 >= 70 && (prevRsi === null || prevRsi < 70)) {
      out.push({ rule: "rsi_overbought", direction: "neutral", strength: 2, price: quote.price, level: null, title: `${name}RSI 进入超买区`, body: `14 日 RSI 升至 ${rsi14.toFixed(1)}，短线情绪偏热。` });
    }
    if (rsi14 <= 30 && (prevRsi === null || prevRsi > 30)) {
      out.push({ rule: "rsi_oversold", direction: "neutral", strength: 2, price: quote.price, level: null, title: `${name}RSI 进入超卖区`, body: `14 日 RSI 降至 ${rsi14.toFixed(1)}，短线情绪偏冷。` });
    }
  }

  // 5. Volatility regime jump.
  if (vol !== null && prevVol !== null && prevVol > 0 && vol > prevVol * 1.5) {
    out.push({ rule: "vol_spike", direction: "neutral", strength: 2, price: quote.price, level: null, title: `${name}波动率骤升`, body: `20 日已实现波动率 ${vol.toFixed(1)}%（此前 ${prevVol.toFixed(1)}%），行情节奏变化，波动可能放大。` });
  }

  // 6. Big move: the quote's own change, or today's bar against ATR.
  const changePct = quote.previousClose ? ((quote.price - quote.previousClose) / quote.previousClose) * 100 : null;
  if (changePct !== null && Math.abs(changePct) >= 1) {
    out.push({
      rule: "big_move", direction: changePct > 0 ? "up" : "down", strength: 2, price: quote.price, level: null,
      title: `${name}单日波动约 ${Math.abs(changePct).toFixed(2)}%`,
      body: `${name}较昨收 ${PCT(changePct)}。`,
    });
  }
  if (atr14 !== null && quote.open !== null) {
    const fromOpen = (quote.price - quote.open) / atr14;
    if (Math.abs(fromOpen) >= 0.8) {
      out.push({
        rule: "big_move", direction: fromOpen > 0 ? "up" : "down", strength: 2, price: quote.price, level: null,
        title: `${name}盘中异动`,
        body: `较今日开盘 ${PCT(changePct !== null ? changePct : ((quote.price - quote.open) / quote.open) * 100)}，约 ${Math.abs(fromOpen).toFixed(1)} 倍 ATR。`,
      });
    }
  }

  // 7. Approaching a key level: context only (strength 1), the reader decides.
  if (atr14 !== null) {
    const near = [...levels.resistance, ...levels.support]
      .map((l) => ({ l, d: Math.abs(quote.price - l.price) }))
      .sort((a, b) => a.d - b.d)[0];
    if (near && near.d <= atr14 * 0.3) {
      const above = near.l.price >= quote.price;
      out.push({
        rule: "near_level", direction: "neutral", strength: 1, price: quote.price, level: near.l.price,
        title: `${name}逼近${near.l.kind} ${near.l.price.toFixed(2)}`,
        body: `${name}距${above ? "上方" : "下方"}${near.l.kind}（${near.l.price.toFixed(2)}）不足 0.3 倍 ATR，关注是否测试。`,
      });
    }
  }

  // 8. Gold and the dollar moving the same way — the usual hedge broke for a day.
  const dxyPct = input.dxy?.changePercent ?? null;
  if (changePct !== null && dxyPct !== null && Math.abs(changePct) >= 0.8 && Math.abs(dxyPct) >= 0.3 && Math.sign(changePct) === Math.sign(dxyPct)) {
    out.push({
      rule: "dxy_divergence", direction: changePct > 0 ? "up" : "down", strength: 2, price: quote.price, level: null,
      title: `${name}与美元同向波动`,
      body: `${name} ${PCT(changePct)}，美元指数同向 ${PCT(dxyPct)}，常见的反向关系当日失效，多看驱动消息。`,
    });
  }

  // 9. Bollinger squeeze release: bands were narrow, price just left them.
  const boll = bollinger(closes);
  if (boll && quote.price > boll.upper) {
    out.push({ rule: "boll_break", direction: "up", strength: 1, price: quote.price, level: boll.upper, title: `${name}离开布林上轨`, body: `价格站上 20 日布林上轨（${boll.upper.toFixed(2)}），趋势偏强。` });
  } else if (boll && quote.price < boll.lower) {
    out.push({ rule: "boll_break", direction: "down", strength: 1, price: quote.price, level: boll.lower, title: `${name}离开布林下轨`, body: `价格跌破 20 日布林下轨（${boll.lower.toFixed(2)}），趋势偏弱。` });
  }

  // 10. MACD histogram sign change: momentum turned before price confirms.
  if (macdV && prevHistogram !== null) {
    if (macdV.histogram > 0 && prevHistogram <= 0) {
      out.push({ rule: "macd_turn", direction: "up", strength: 1, price: quote.price, level: null, title: `${name}MACD 动能转强`, body: `日线 MACD 柱转正，下行动能减弱。` });
    }
    if (macdV.histogram < 0 && prevHistogram >= 0) {
      out.push({ rule: "macd_turn", direction: "down", strength: 1, price: quote.price, level: null, title: `${name}MACD 动能转弱`, body: `日线 MACD 柱转负，上行动能减弱。` });
    }
  }
  return out;
}
