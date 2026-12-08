// The advisories list on /market: recent key-point events with the model's comment when one was
// written, newest first. Server-rendered from the page loader (refreshed with the page).
import { beijingDate, beijingTime } from "@aihot/contracts/time";

interface Advisory {
  id: number;
  title: string;
  comment: string | null;
  body: string;
  occurredAt: string;
  strength: number;
}

const STRENGTH_LABEL = ["", "关注", "信号", "重要"];

export interface Performance {
  windowDays: number;
  rules: Array<{ rule: string; total: number; success: number; fail: number; pending: number; rate: number | null }>;
  review: {
    days: number;
    from: string | null;
    to: string | null;
    stats: Array<{ rule: string; signals: number; stood: number; failed: number; rate: number | null; base: number | null }>;
  } | null;
}

const RULE_ZH: Record<string, string> = { breakout: "向上突破", breakdown: "向下跌破" };
const pctText = (rate: number | null) => (rate === null ? "—" : `${Math.round(rate * 100)}%`);
const dayText = (day: string | null) => (day ? day.slice(2).replace(/-/g, ".") : "—");

export function Advisories({ items, performance }: { items: Advisory[]; performance: Performance | null }) {
  return (
    <section className="card mt-4 p-4">
      <h2 className="mb-3 text-[15px] font-semibold text-ink">关键点信号</h2>
      {items.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-ink-4">还没有触发过信号。触发条件包括：突破或跌破关键位、盘中半小时急涨急跌、单日大幅波动、均线交叉、RSI 极值、波动骤升等。</p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {items.map((a) => (
            <li key={a.id} className="py-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-[14px] font-medium text-ink">{a.title}</p>
                <span className="shrink-0 text-[11px] tabular-nums text-ink-4">{beijingDate(a.occurredAt).slice(5)} {beijingTime(a.occurredAt)} · {STRENGTH_LABEL[a.strength] ?? ""}</span>
              </div>
              <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{a.comment ?? a.body}</p>
            </li>
          ))}
        </ul>
      )}
      {performance?.review && performance.review.stats.some((s) => s.signals > 0) && (
        <div className="mt-3 border-t border-line-soft pt-2.5">
          <p className="mb-1 text-[12px] font-medium text-ink-3">
            历史复核（{dayText(performance.review.from)} 至 {dayText(performance.review.to)}，{performance.review.days} 个交易日，收盘价口径）
          </p>
          <ul className="space-y-0.5">
            {performance.review.stats.map((s) => (
              <li key={s.rule} className="flex items-baseline justify-between text-[12.5px] tabular-nums">
                <span className="text-ink-3">{RULE_ZH[s.rule] ?? s.rule} {s.signals} 次</span>
                <span className="text-ink-2">
                  第三日仍站住 {pctText(s.rate)}
                  {s.base !== null && <span className="ml-1 text-ink-4">（任意一天 {Math.round(s.base * 100)}%）</span>}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11.5px] leading-relaxed text-ink-4">只用每日收盘价逐日走查这条规则自身的记录：描述过去，不承诺未来。</p>
        </div>
      )}
      {performance && performance.rules.length > 0 && (
        <div className="mt-3 border-t border-line-soft pt-2.5">
          <p className="mb-1 text-[12px] font-medium text-ink-3">命中率复盘（近 {performance.windowDays} 天，第三日收盘仍在方向一侧算站住）</p>
          <ul className="space-y-0.5">
            {performance.rules.map((r) => (
              <li key={r.rule} className="flex items-baseline justify-between text-[12.5px] tabular-nums">
                <span className="text-ink-3">{RULE_ZH[r.rule] ?? r.rule} {r.total} 次</span>
                <span className="text-ink-2">
                  站住 {pctText(r.rate)}
                  {r.pending > 0 && <span className="ml-1 text-ink-4">待验证 {r.pending}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-3 border-t border-line-soft pt-2 text-[12px] text-ink-4">信号由规则自动计算，不构成投资建议；RSS 订阅：<a href="/feed/market.xml" className="underline-offset-2 hover:underline">/feed/market.xml</a></p>
    </section>
  );
}
