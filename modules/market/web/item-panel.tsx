// The market module's panel beside an article: the classified direction, what drove it, and what
// gold did in the 15 minutes, hour and 4 hours after publication. It reads the module's public
// API after hydration and stays away for an article the module has not classified; nothing here
// calls a model.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { RailSection } from "@aihot/web/components/ui/Page";
import type { ItemPanelPart } from "@aihot/web/modules";

type Direction = "bullish" | "bearish" | "neutral";
type Verdict = "aligned" | "diverged" | "flat" | "pending" | "none";

interface Answer {
  impact: {
    direction: Direction;
    confidence: number;
    drivers: string[];
    impact: { base: { price: number; at: string }; moves: Array<{ minutes: number; percent: number | null }> } | null;
    verdict: Verdict;
  } | null;
}

const DIRECTION_ZH: Record<Direction, string> = { bullish: "利多金价", bearish: "利空金价", neutral: "影响中性" };
const DIRECTION_COLOR: Record<Direction, string> = { bullish: "text-up", bearish: "text-down", neutral: "text-ink-3" };
const MINUTES_ZH = (minutes: number) => (minutes < 60 ? `${minutes} 分钟后` : `${minutes / 60} 小时后`);
const VERDICT_ZH: Record<Verdict, string | null> = {
  aligned: "发布后 1 小时，金价的走势与这一判断一致。",
  diverged: "发布后 1 小时，金价的走势与这一判断相反：可能有更强的驱动在起作用。",
  flat: "发布后 1 小时金价波动不大，消息面暂未明显反应。",
  pending: "发布未满 1 小时，或分钟行情尚未入库，稍后再看。",
  none: "这条消息对金价的方向不明；下面是发布后的实际走势。",
};
const pct = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;

const ItemPanel: ItemPanelPart = ({ articleId }) => {
  const [data, setData] = useState<Answer["impact"]>(null);
  const [read, setRead] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch(`/api/v1/market/impact?article=${encodeURIComponent(articleId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json: Answer | null) => { if (alive) { setData(json?.impact ?? null); setRead(true); } })
      .catch(() => { if (alive) setRead(true); });
    return () => { alive = false; };
  }, [articleId]);
  if (!read || !data) return null;
  const verdict = VERDICT_ZH[data.verdict];
  return (
    <RailSection title="金价影响">
      <div className="flex items-baseline gap-2">
        <span className={`text-[14px] font-semibold ${DIRECTION_COLOR[data.direction]}`}>{DIRECTION_ZH[data.direction]}</span>
        <span className="text-[12px] text-ink-4">模型判断 · 置信度 {Math.round(data.confidence * 100)}%</span>
      </div>
      {data.drivers.length > 0 && <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">{data.drivers.join(" · ")}</p>}
      {data.impact && (
        <dl className="mt-3 space-y-1 text-[13px]">
          <div className="flex justify-between gap-3">
            <dt className="text-ink-3">发布时伦敦金</dt>
            <dd className="tabular-nums text-ink">{data.impact.base.price.toFixed(2)}</dd>
          </div>
          {data.impact.moves.map((m) => (
            <div key={m.minutes} className="flex justify-between gap-3">
              <dt className="text-ink-3">{MINUTES_ZH(m.minutes)}</dt>
              <dd className={`tabular-nums ${m.percent === null ? "text-ink-4" : m.percent >= 0 ? "text-up" : "text-down"}`}>{m.percent === null ? "—" : pct(m.percent)}</dd>
            </div>
          ))}
        </dl>
      )}
      {verdict && <p className="mt-2 text-[12.5px] leading-relaxed text-ink-3">{verdict}</p>}
      <Link to="/market" className="mt-2 inline-block text-[12.5px] text-accent hover:underline">行情、关键位与信号 →</Link>
      <p className="mt-2 text-[11.5px] leading-relaxed text-ink-4">金价反应由规则按分钟行情计算，仅供参考，不构成投资建议。</p>
    </RailSection>
  );
};

export default ItemPanel;
