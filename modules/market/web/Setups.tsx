// The classic-signals table on /market: twelve signals by five time frames. A cell is the signal's
// state on that frame's closed bars, and what the signal has been worth there: after it fired, how
// often the price closed on its side within the frame's horizon, against the same reading on any
// bar. Server-rendered from the page loader; the column of the chart's interval is marked.
import { Fragment } from "react";
import { beijingDate, beijingTime } from "@aihot/contracts/time";

interface SignalStats {
  samples: number;
  hit: number;
  base: number;
  leg: number | null;
  legBase: number | null;
  pre: number | null;
  thin: boolean;
  edge: "above" | "below" | null;
}

export interface SetupsData {
  symbol: string;
  frames: Array<{
    frame: string;
    label: string;
    horizonLabel: string;
    lastBar: string;
    source: { label: string; first: string; last: string; bars: number } | null;
    signals: Array<{
      setup: string;
      label: string;
      group: string;
      direction: "up" | "down";
      holdingLabel: string;
      status: "new" | "holding" | null;
      barsSince: number | null;
      since: string | null;
      stats: SignalStats | null;
    }>;
  }>;
}

const EDGE_ZH = { above: "高于常态", below: "低于常态" } as const;

function Cell({ signal, marked }: { signal: SetupsData["frames"][number]["signals"][number]; marked: boolean }) {
  const { stats } = signal;
  const state = signal.status === "new" ? "刚触发" : signal.status === "holding" ? `${signal.barsSince} 根前` : null;
  const note = signal.status === "holding" ? signal.holdingLabel : signal.status === "new" ? "最新一根已收盘 K 线上出现" : "";
  const detail = stats
    ? [
        `同向：信号后收盘在信号方向的比例 ${stats.hit}%；常态：任意 K 线同口径 ${stats.base}%`,
        stats.leg !== null && stats.legBase !== null ? `先走出 1 个 ATR 才反向：${stats.leg}%（常态 ${stats.legBase}%）` : "",
        stats.pre !== null ? `信号前 5 根已在信号方向：${stats.pre}%` : "",
      ].filter(Boolean).join("\n")
    : "";
  return (
    <td className={`border-t border-line-soft px-2 py-2 align-top ${marked ? "bg-accent-soft" : ""}`}>
      <span
        title={[note, detail].filter(Boolean).join("\n")}
        className={`inline-block rounded-mark px-1.5 py-0.5 text-[12px] font-medium ${state ? (signal.direction === "up" ? "bg-up/10 text-up" : "bg-down/10 text-down") : "text-ink-4"}`}
      >
        {state ?? "—"}
      </span>
      {stats && !stats.thin ? (
        <p className="num mt-1 text-[12px] leading-snug text-ink-3">
          同向 {stats.hit.toFixed(1)}% · 常态 {stats.base.toFixed(1)}% · n {stats.samples}
          {stats.edge && <span className="ml-1 font-medium text-accent">{EDGE_ZH[stats.edge]}</span>}
        </p>
      ) : (
        <p className="num mt-1 text-[12px] leading-snug text-ink-4">{stats ? `样本少 · n ${stats.samples}` : "实测待首次夜间统计"}</p>
      )}
    </td>
  );
}

export function Setups({ data, selected }: { data: SetupsData | null; selected: string }) {
  if (!data || data.frames.length === 0) return null;
  const frames = data.frames;
  // The rows follow the first frame's order, grouped by indicator.
  const groups = [...new Set(frames[0]!.signals.map((s) => s.group))];
  return (
    <section className="card mt-4 p-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-[15px] font-semibold text-ink">
          经典信号 · 多周期 <span className="text-[12px] font-normal text-ink-4">状态读自已收盘 K 线，最后一根 {beijingTime(frames[0]!.lastBar)} 收盘</span>
        </h2>
        <p className="text-[12px] text-ink-4">
          同向 = 信号后一段时间内收盘落在信号方向；常态 = 同一口径下任意 K 线的比例
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[880px] border-separate border-spacing-0 text-[13px]">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 whitespace-nowrap bg-surface px-2 py-1.5 text-left text-[12px] font-medium text-ink-3">信号</th>
              {frames.map((f) => (
                <th
                  key={f.frame}
                  title={f.source ? `${f.source.label}：${beijingDate(f.source.first)} 至 ${beijingDate(f.source.last)}，${f.source.bars.toLocaleString()} 根 K 线` : ""}
                  className={`px-2 py-1.5 text-left align-bottom font-medium ${f.frame === selected ? "bg-accent-soft text-accent" : "text-ink-2"}`}
                >
                  <span className="text-[13px]">{f.label}</span>
                  <span className="ml-1.5 text-[11.5px] font-normal text-ink-4">看 {f.horizonLabel}</span>
                  <span className="block text-[11px] font-normal text-ink-4">{f.source ? <>{f.source.label} · <span className="whitespace-nowrap">{f.source.bars.toLocaleString()} 根</span></> : "实测待首次夜间统计"}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <Fragment key={group}>
                <tr>
                  <td colSpan={frames.length + 1} className="px-2 pb-0.5 pt-2.5 text-[11px] font-medium tracking-[0.08em] text-ink-4">{group}</td>
                </tr>
                {frames[0]!.signals.filter((s) => s.group === group).map((row) => (
                  <tr key={row.setup}>
                    <td className="sticky left-0 z-10 whitespace-nowrap border-t border-line-soft bg-surface px-2 py-2 text-ink">{row.label.replace(group, "").trim()}</td>
                    {frames.map((f) => (
                      <Cell key={f.frame} signal={f.signals.find((s) => s.setup === row.setup) ?? row} marked={f.frame === selected} />
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 border-t border-line-soft pt-2 text-[12px] leading-relaxed text-ink-4">
        信号是对已经走出的行情的确认；表里是历史比例，不是对后面行情的判断。鼠标停在同向比例上可看另外两项口径。仅供参考，不构成投资建议。
      </p>
    </section>
  );
}
