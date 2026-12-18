// The classic signals on /market, five time frames. What is shown first is each frame's reading:
// the trend (how many of the three trend pairs point up and how many down), the signals that fired
// on the newest closed bar, the events still on from earlier — breakouts, RSI extremes, band
// breaks — with the mark on the few whose record stands off the base rate, and when that newest
// bar closed. The twelve-by-five table with every signal's measured record sits under it, folded
// away until asked for. The row of the chart's interval is marked; picking a row switches the chart to that frame.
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

interface Signal {
  setup: string;
  label: string;
  group: string;
  direction: "up" | "down";
  holdingLabel: string;
  status: "new" | "holding" | null;
  barsSince: number | null;
  since: string | null;
  stats: SignalStats | null;
}

export interface SetupsData {
  symbol: string;
  frames: Array<{
    frame: string;
    label: string;
    horizonLabel: string;
    lastBar: string;
    source: { label: string; first: string; last: string; bars: number } | null;
    signals: Signal[];
  }>;
}

const EDGE_ZH = { above: "高于常态", below: "低于常态" } as const;
/** The indicators whose two signals are a state of the bar: one of every pair is on at any time, so they are read as a vote. */
const TREND_GROUPS = new Set(["均线", "MACD", "KDJ"]);

function Cell({ signal, marked }: { signal: Signal; marked: boolean }) {
  const { stats } = signal;
  const state = signal.status === "new" ? "最新一根" : signal.status === "holding" ? `${signal.barsSince} 根前` : null;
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

/** A signal that is on: its name, how long it has held, and the mark when its record stands off the base rate. */
function Chip({ signal }: { signal: Signal }) {
  const { stats } = signal;
  const held = signal.status === "holding" && signal.barsSince !== null ? ` · ${signal.barsSince} 根前` : "";
  const edge = stats && !stats.thin && stats.edge
    ? { mark: stats.edge === "above" ? "▲" : "▼", title: `${signal.label}在这个周期出现后，同向 ${stats.hit}%，常态 ${stats.base}%，样本 ${stats.samples}：${EDGE_ZH[stats.edge]}` }
    : null;
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-mark px-1.5 py-0.5 text-[12px] font-medium ${signal.direction === "up" ? "bg-up/10 text-up" : "bg-down/10 text-down"}`}>
      {signal.label}{held}
      {edge && <span title={edge.title} className="text-[11px]">{edge.mark}</span>}
    </span>
  );
}

/** A frame's trend: how many of the three trend pairs point up and how many down; red is up, green is down, as on the rest of the page. */
function Trend({ signals }: { signals: Signal[] }) {
  const votes = signals.filter((s) => TREND_GROUPS.has(s.group) && s.status !== null);
  const up = votes.filter((s) => s.direction === "up").length;
  const down = votes.length - up;
  return (
    <span className="num text-[12.5px]">
      <span className="text-ink-4">趋势</span>{" "}
      {up + down === 0 ? <span className="text-ink-4">—</span> : (
        <>
          {up > 0 && <span className="font-medium text-up">{up} 多</span>}
          {up > 0 && down > 0 && <span className="mx-1 text-ink-4">·</span>}
          {down > 0 && <span className="font-medium text-down">{down} 空</span>}
        </>
      )}
    </span>
  );
}

/** The signals on in a frame, less a band break beside a breakout of its side: the two are one event, shown once. */
function shown(frame: SetupsData["frames"][number]): Signal[] {
  const on = frame.signals.filter((s) => s.status !== null);
  return on.filter((s) => s.group !== "布林带" || !on.some((b) => b.group === "突破" && b.direction === s.direction));
}

/** When the frame's newest closed bar closed: the clock, with the day in front when it closed before the day of the newest bar read. */
function closedLabel(lastBar: string, newestDay: string): string {
  const day = beijingDate(lastBar);
  return `${day === newestDay ? "" : `${day.slice(5)} `}${beijingTime(lastBar)} 收盘`;
}

function FrameRow({ frame, marked, newestDay, onPick }: { frame: SetupsData["frames"][number]; marked: boolean; newestDay: string; onPick: (frame: string) => void }) {
  const signals = shown(frame);
  const fresh = signals.filter((s) => s.status === "new");
  // A trend signal that holds is the vote above; what is listed as held are the events.
  const holding = signals.filter((s) => s.status === "holding" && !TREND_GROUPS.has(s.group));
  const group = (name: string, chips: Signal[]) => chips.length > 0 && (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="text-[12px] text-ink-4">{name}</span>
      {chips.map((s) => <Chip key={s.setup} signal={s} />)}
    </span>
  );
  return (
    <li className={`rounded-tile border px-3 py-2 ${marked ? "border-accent bg-accent-soft" : "border-line-soft"}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <button
          type="button"
          aria-pressed={marked}
          title="把图表切到这个周期"
          onClick={() => onPick(frame.frame)}
          className="min-h-7 rounded-mark px-1.5 text-[13px] font-medium text-ink hover:bg-well"
        >
          {frame.label}
        </button>
        <Trend signals={frame.signals} />
        {group("最新一根", fresh)}
        {group("持续中", holding)}
        <span title={`这个周期最新一根已收盘 K 线：${beijingDate(frame.lastBar)} ${beijingTime(frame.lastBar)}`} className="text-[12px] text-ink-4 sm:ml-auto">
          {closedLabel(frame.lastBar, newestDay)}
        </span>
      </div>
    </li>
  );
}

export function Setups({ data, selected, onPick }: { data: SetupsData | null; selected: string; onPick: (frame: string) => void }) {
  if (!data || data.frames.length === 0) return null;
  const frames = data.frames;
  // The rows follow the first frame's order, grouped by indicator.
  const groups = [...new Set(frames[0]!.signals.map((s) => s.group))];
  // A row's close time is printed with its day when the bar closed before the day of the newest bar read.
  const newestDay = beijingDate(frames[0]!.lastBar);
  return (
    <section className="card mt-4 p-4">
      <h2 className="text-[15px] font-semibold text-ink">
        经典信号 · 多周期 <span className="text-[12px] font-normal text-ink-4">状态读自已收盘 K 线</span>
      </h2>
      <ul className="mt-3 space-y-1.5">
        {frames.map((f) => <FrameRow key={f.frame} frame={f} marked={f.frame === selected} newestDay={newestDay} onPick={onPick} />)}
      </ul>
      <p className="mt-3 text-[12px] leading-relaxed text-ink-4">
        趋势 = 均线、MACD、KDJ 三对信号里看多、看空的各几个。<span className="text-[11px] text-accent">▲</span> 这个信号在这个周期出现后，收盘落在它方向的比例高于常态；<span className="text-[11px] text-accent">▼</span> 低于常态（差别超过 3.2 个标准误，这是 60 个组合同时比较的校正线；停在标记上看数字）。信号是对已经走出的行情的确认，不是对后面行情的判断。仅供参考，不构成投资建议。
      </p>
      <details className="group mt-3">
        <summary className="cursor-pointer list-none rounded-mark px-1.5 py-1 text-[12.5px] text-ink-3 hover:bg-well [&::-webkit-details-marker]:hidden">
          {frames[0]!.signals.length} 个信号的明细：各周期的状态与实测
          <span className="ml-1 inline-block transition-transform group-open:rotate-90">▸</span>
        </summary>
        <p className="mt-2 text-[12px] text-ink-4">
          同向 = 信号后一段时间内收盘落在信号方向，每个周期的观察长度见表头；常态 = 同一口径下任意 K 线的比例。
        </p>
        <div className="mt-2 overflow-x-auto">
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
      </details>
    </section>
  );
}
