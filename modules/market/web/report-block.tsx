// The market module's block on the daily report page: yesterday's gold close, today's key levels
// and the rule-based stance, in one strip. Client-fetched (the paper's page is shared-cached), and
// it renders nothing while there is no data, so a site without the poller keeps a plain paper.
import { useEffect, useState } from "react";

interface Snapshot {
  date: string;
  snapshot: { metrics?: Record<string, number | null>; levels?: { resistance?: Array<{ price: number; kind: string }>; support?: Array<{ price: number; kind: string }>; pivot?: number | null; reference?: number } | null } | null;
  stance: { stance: string; stanceLabel?: string; technical?: number; sentiment?: number; reasons?: string[] } | null;
}

const STANCE_ZH: Record<string, string> = { bullish: "偏多", bearish: "偏空", range: "震荡" };

export default {
  Block: function ReportBlock({ edition }: { kind: string; edition: string }) {
    const [data, setData] = useState<Snapshot | null>(null);
    useEffect(() => {
      let alive = true;
      fetch(`/api/v1/market/daily/${encodeURIComponent(edition)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((json: Snapshot | null) => {
          if (alive && json && (json.snapshot || json.stance)) setData(json);
        })
        .catch(() => {});
      return () => { alive = false; };
    }, [edition]);
    if (!data) return null;
    const levels = data.snapshot?.levels;
    const stanceLabel = data.stance ? STANCE_ZH[data.stance.stance] ?? data.stance.stance : null;
    return (
      <section className="border-b border-line">
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 py-4">
          <span className="font-semibold text-accent">行情与关键位</span>
          {levels?.reference != null && <span className="text-[14px] text-ink-2">伦敦金现参考 {Number(levels.reference).toFixed(2)}</span>}
          {levels?.resistance?.length ? <span className="text-[14px] text-ink-2">上方阻力 {levels.resistance.map((l) => `${Number(l.price).toFixed(2)}`).join(" / ")}</span> : null}
          {levels?.support?.length ? <span className="text-[14px] text-ink-2">下方支撑 {levels.support.map((l) => `${Number(l.price).toFixed(2)}`).join(" / ")}</span> : null}
          {stanceLabel && <span className="text-[14px] text-ink-2">综合倾向 {stanceLabel}</span>}
          <span className="text-[12px] text-ink-4">规则自动计算，不构成投资建议</span>
        </div>
      </section>
    );
  },
};
