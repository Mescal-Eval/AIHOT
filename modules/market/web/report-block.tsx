// The market module's block on the daily report page: the day before's gold bars, signals and news
// read, the day's key levels and stance, and the macro events ahead. Client-fetched (the paper's
// page is shared-cached), and it renders nothing while there is no data, so a site without the
// poller keeps a plain paper.
import { useEffect, useState } from "react";
import { beijingTime } from "@aihot/contracts/time";

interface Level { price: number; kind: string; near?: number }

interface DayBar { symbol: string; name: string; digits: number; day: string; open: number; high: number; low: number; close: number; changePercent: number | null }

interface DayReport {
  date: string;
  bars: DayBar[];
  advisories: Array<{ id: number; direction: "up" | "down" | "neutral"; title: string; strength: number; occurredAt: string }>;
  drivers: { bullish: number; bearish: number; neutral: number };
  snapshot: { day: string; levels?: { resistance?: Level[]; support?: Level[]; reference?: number } | null } | null;
  stance: { stance: string; reasons?: string[] } | null;
  events: Array<{ label: string; exact: boolean; beijing: { day: string; time: string } }>;
}

const STANCE_ZH: Record<string, string> = { bullish: "偏多", bearish: "偏空", range: "震荡" };
const CAPTION = "mb-1.5 text-[12px] font-medium tracking-[0.08em] text-ink-4";
const ARROW: Record<DayReport["advisories"][number]["direction"], string> = { up: "▲", down: "▼", neutral: "●" };

const signed = (value: number, digits: number) => `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;
const changeTone = (value: number | null) => (value === null || value === 0 ? "text-ink-2" : value > 0 ? "text-up" : "text-down");

/** "3795.19 阻力R1": the line that names the cluster, with the round number beside it when there is one. */
function LevelTag({ level }: { level: Level }) {
  return (
    <span className="whitespace-nowrap">
      <span className="num text-ink">{level.price.toFixed(2)}</span>
      <span className="text-[12px] text-ink-4"> {level.kind}{level.near !== undefined ? ` · 近 ${level.near} 关口` : ""}</span>
    </span>
  );
}

export default {
  Block: function ReportBlock({ edition }: { kind: string; edition: string }) {
    const [data, setData] = useState<DayReport | null>(null);
    useEffect(() => {
      let alive = true;
      fetch(`/api/v1/market/daily/${encodeURIComponent(edition)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((json: DayReport | null) => {
          if (alive && json && (json.snapshot || json.stance || json.bars?.length)) setData(json);
        })
        .catch(() => {});
      return () => { alive = false; };
    }, [edition]);
    if (!data) return null;
    const levels = data.snapshot?.levels;
    // Nearest first on both sides, as a reader meets them from the current price.
    const resistance = [...(levels?.resistance ?? [])].sort((a, b) => a.price - b.price);
    const support = [...(levels?.support ?? [])].sort((a, b) => b.price - a.price);
    const previousDay = data.bars[0]?.day ?? data.date;
    // The levels row right below already lists the nearest resistance and support.
    const reasons = (data.stance?.reasons ?? []).filter((r) => !/^(上方阻力|下方支撑)/.test(r)).slice(0, 3);
    const newsTotal = data.drivers.bullish + data.drivers.bearish + data.drivers.neutral;
    const stanceLabel = data.stance ? STANCE_ZH[data.stance.stance] ?? data.stance.stance : null;
    return (
      <section className="border-b border-line py-4">
        <div className="mb-3 flex items-baseline justify-between gap-4">
          <h2 className="text-[15px] font-semibold text-accent">行情与关键位</h2>
          <a href="/market" className="inline-flex min-h-7 items-center text-[12.5px] font-medium text-ink-3 transition-colors hover:text-accent">完整行情与信号 →</a>
        </div>

        <div className="grid gap-x-10 gap-y-4 sm:grid-cols-2">
          <div>
            <p className={CAPTION}>昨日行情 · {previousDay.slice(5).replace("-", "/")}</p>
            {data.bars.length ? data.bars.map((b) => (
              <div key={b.symbol} className="flex flex-wrap items-baseline gap-x-3 border-b border-line py-2 last:border-0 last:pb-0">
                <span className="text-[13px] text-ink-2">{b.name}</span>
                <span className="num text-[22px] font-semibold leading-none tracking-[-0.02em] text-ink">{b.close.toFixed(b.digits)}</span>
                {b.changePercent !== null && <span className={`num text-[13px] font-medium ${changeTone(b.changePercent)}`}>{signed(b.changePercent, 2)}%</span>}
                <span className="num ml-auto text-[12px] text-ink-4">开 {b.open.toFixed(b.digits)} · 高 {b.high.toFixed(b.digits)} · 低 {b.low.toFixed(b.digits)}</span>
              </div>
            )) : <p className="py-2 text-[13px] text-ink-4">日线尚未入库</p>}
          </div>

          <div>
            <p className={CAPTION}>今日关键位 · 伦敦金现</p>
            {levels?.reference != null ? (
              <ul className="space-y-1.5 text-[13.5px]">
                <li className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-ink-4">参考</span>
                  <span className="num text-[18px] font-semibold leading-none text-ink">{Number(levels.reference).toFixed(2)}</span>
                </li>
                {resistance.length > 0 && <li className="flex flex-wrap gap-x-3 gap-y-1"><span className="text-ink-4">阻力</span>{resistance.map((l) => <LevelTag key={l.price} level={l} />)}</li>}
                {support.length > 0 && <li className="flex flex-wrap gap-x-3 gap-y-1"><span className="text-ink-4">支撑</span>{support.map((l) => <LevelTag key={l.price} level={l} />)}</li>}
              </ul>
            ) : <p className="py-2 text-[13px] text-ink-4">当日关键位尚未生成</p>}
          </div>

          <div>
            <p className={CAPTION}>方向背景与消息面</p>
            {stanceLabel ? (
              <>
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-[20px] font-semibold text-ink">{stanceLabel}</span>
                  {reasons.length > 0 && <span className="text-[13px] text-ink-2">{reasons.join("；")}</span>}
                </p>
              </>
            ) : <p className="py-2 text-[13px] text-ink-4">当日的方向背景尚未生成</p>}
            {newsTotal > 0 && (
              <p className="num mt-2 text-[13px] text-ink-2">
                昨日入选 {newsTotal} 条：<span className="text-up">利多金价 {data.drivers.bullish}</span> · <span className="text-down">利空金价 {data.drivers.bearish}</span>
                {data.drivers.neutral > 0 && <span> · 中性 {data.drivers.neutral}</span>}
              </p>
            )}
          </div>

          <div>
            <p className={CAPTION}>昨日关键点信号</p>
            {data.advisories.length ? (
              <ol className="space-y-1 text-[13.5px]">
                {data.advisories.map((a) => (
                  <li key={a.id} className="flex gap-2">
                    <span className={`w-2 shrink-0 text-[10px] leading-[22px] ${a.direction === "up" ? "text-up" : a.direction === "down" ? "text-down" : "text-ink-4"}`} aria-hidden="true">{ARROW[a.direction]}</span>
                    <span className="num shrink-0 text-ink-4">{beijingTime(a.occurredAt)}</span>
                    <span className="text-ink-2">{a.title}</span>
                  </li>
                ))}
              </ol>
            ) : <p className="py-2 text-[13px] text-ink-4">没有触发关键点信号</p>}
          </div>
        </div>

        {data.events?.length > 0 && (
          <div className="mt-4 border-t border-line pt-3">
            <p className={CAPTION}>接下来看什么 <span className="font-normal tracking-normal">北京时间</span></p>
            <ul className="flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
              {data.events.map((e) => (
                <li key={e.beijing.day + e.label}>
                  <span className="num text-ink">{e.beijing.day.slice(5).replace("-", "/")} {e.beijing.time}</span>
                  <span className="ml-1.5 text-ink-2">{e.label}</span>
                  {!e.exact && <span className="ml-1 text-[11px] text-ink-4">预计</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="mt-3 text-[12px] text-ink-4">由规则自动计算，不构成投资建议。</p>
      </section>
    );
  },
};
