// /market — the price panel: live quote cards (client-polled), the XAU chart, the day's key levels,
// the tape's state on five time frames and the direction background, the classic signals, the recent
// advisories, and the disclaimer everywhere. Server loader carries only the slowly changing parts
// (levels, background, signals, advisories); prices never sit in a shared cache, and the tape
// readings are followed client-side, a minute at a time.
import { useLoaderData } from "react-router";
import { useEffect, useRef, useState } from "react";
import { SEO_TITLES, subjectAfter } from "@aihot/site";
import { beijingStamp, beijingTime } from "@aihot/contracts/time";
import { cachedPage, loadOr404, pageHeaders } from "@aihot/web/lib/api.server";
import { pageReuse } from "@aihot/web/lib/page-reuse";
import { pageMeta, breadcrumbLd } from "@aihot/web/lib/seo";
import type { Screen } from "@aihot/web/components/shell/screens";
import { EmptyState } from "@aihot/web/components/ui/Page";
import { Chart, isChartRange, type ChartRange } from "./Chart";
import { QuoteCards } from "./QuoteCards";
import { Advisories, type Performance } from "./Advisories";
import { Drivers } from "./Drivers";
import { Macro, type MacroData } from "./Macro";
import { Related } from "./Related";
import { Setups, type SetupsData } from "./Setups";

export const handle: Screen = { tab: "market", name: "行情" };
export { pageHeaders as headers };
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

/** What the last half hour did against its norms, as the API's `tape` field carries it. */
interface TapeData {
  state: string;
  stateLabel: string;
  move30: number;
  move60: number | null;
  z30: number;
  rvol: number | null;
  jumpAt: string | null;
  asOf: string;
}

/** One time frame's latest reading, as the API's `frames` field carries it: the half hour first, then the longer frames that have a record. */
interface FrameData {
  frame: string;
  state: string;
  stateLabel: string;
  /** Percent over the frame's window (six bars), signed. */
  move: number;
  z: number;
  rvol: number | null;
  asOf: string;
}

/** One stretch of today the tape held one state, as the API's `timeline` field carries it. */
interface TapeSegmentView {
  from: string;
  to: string;
  state: string;
  direction: string | null;
}

interface PageData {
  levels: {
    reference: number;
    /** `near`: the round number beside a line the cluster is named by (a mean, a pivot). */
    resistance: Array<{ price: number; kind: string; near?: number }>;
    support: Array<{ price: number; kind: string; near?: number }>;
    pivot: number | null;
  } | null;
  metrics: Record<string, number | null> | null;
  day: string | null;
  stance: { stance: string; stanceLabel: string; technical: number; sentiment: number; reasons: string[]; asOf: string | null } | null;
  tape: TapeData | null;
  /** The tape's readings on every time frame with a record, the half hour included. */
  frames: FrameData[];
  timeline: TapeSegmentView[];
  setups: SetupsData | null;
  advisories: Array<{ id: number; title: string; comment: string | null; body: string; occurredAt: string; strength: number }>;
  macro: MacroData | null;
  performance: Performance | null;
  drivers: { bullish: number; bearish: number; neutral: number; items: Array<{ articleId: string; title: string; direction: "bullish" | "bearish" | "neutral"; drivers: string[]; classifiedAt: string }> } | null;
}

export async function loader({ request }: { request: Request }) {
  const [levelsBody, stanceBody, advisoriesBody, driversBody, performanceBody, macroBody, setupsBody] = await Promise.all([
    loadOr404<{ levels: PageData["levels"]; metrics: PageData["metrics"]; day: string | null }>("/api/v1/market/levels?symbol=XAUUSD", { signal: request.signal }),
    loadOr404<{ stance: PageData["stance"]; tape: PageData["tape"]; timeline: TapeSegmentView[]; frames?: FrameData[] }>("/api/v1/market/stance?symbol=XAUUSD", { signal: request.signal }),
    loadOr404<{ advisories: PageData["advisories"] }>("/api/v1/market/advisories?limit=20", { signal: request.signal }),
    loadOr404<{ drivers: PageData["drivers"] }>("/api/v1/market/drivers", { signal: request.signal }),
    loadOr404<PageData["performance"]>("/api/v1/market/performance?days=30", { signal: request.signal }),
    loadOr404<PageData["macro"]>("/api/v1/market/macro", { signal: request.signal }),
    loadOr404<SetupsData>("/api/v1/market/setups?symbol=XAUUSD", { signal: request.signal }),
  ]);
  return cachedPage(30, {
    levels: levelsBody.levels, metrics: levelsBody.metrics, day: levelsBody.day,
    stance: stanceBody.stance, tape: stanceBody.tape ?? null, timeline: stanceBody.timeline ?? [], frames: stanceBody.frames ?? [], setups: setupsBody, advisories: advisoriesBody.advisories, drivers: driversBody.drivers, macro: macroBody ?? null, performance: performanceBody ?? null,
  });
}

export function meta({ loaderData }: { loaderData?: PageData }) {
  const lead = loaderData?.levels ? `伦敦金现参考 ${loaderData.levels.reference.toFixed(2)}，今日关键位与信号。` : "伦敦金现、COMEX 期金与国内金价的实时面板，关键位与信号仅供参考。";
  return pageMeta({
    title: SEO_TITLES.hot ? `${subjectAfter("", "行情")}：黄金实时报价、关键位与信号` : "黄金行情",
    description: lead,
    path: "/market",
    jsonLd: [breadcrumbLd([{ name: "GoldHOT", path: "/" }, { name: "行情", path: "/market" }])],
  });
}

// 品种切换只换 图表与关键位（各自客户端按品种拉取）；盘面状态、方向背景与驱动始终基于伦敦金现。
const CHART_SYMBOLS = [
  { key: "XAUUSD", label: "伦敦金现" },
  { key: "GC", label: "COMEX 期金" },
  { key: "XAGUSD", label: "伦敦银现" },
  { key: "AU0", label: "沪金主连" },
  { key: "AU9999", label: "黄金9999" },
] as const;

/** A level's name, with the round number beside it when the line and the number sit together. */
const levelKind = (l: { kind: string; near?: number }) => (l.near != null ? `${l.kind}（近 ${l.near} 关口）` : l.kind);

const TAPE_POLL_MS = 60_000;
const signed = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(2)}`;

const segmentLabel = (s: TapeSegmentView) => (s.state === "jump" ? `突发·${s.direction === "down" ? "急跌" : "急涨"}` : s.state === "active" ? "波动放大" : "平静");
const segmentBand = (s: TapeSegmentView) => (s.state === "jump" ? (s.direction === "down" ? "bg-down" : "bg-up") : s.state === "active" ? "bg-amber" : "bg-well");

/** The strip's five time frames, shortest first; each judges its last six bars. Picking one puts the chart on it. */
const STRIP = [
  { frame: "5m", label: "5分", window: "近 30 分钟" },
  { frame: "15m", label: "15分", window: "近 90 分钟" },
  { frame: "60m", label: "60分", window: "近 6 小时" },
  { frame: "4h", label: "4小时", window: "近 24 小时" },
  { frame: "1d", label: "日线", window: "近 6 日" },
] as const;

// The strip's cells are narrow: a state goes by its short name, and a jump by its direction.
const falling = (f: FrameData) => f.stateLabel.endsWith("下跌");
const cellState = (f: FrameData) => (f.state === "jump" ? (falling(f) ? "急跌" : "急涨") : f.state === "active" ? "起伏" : "平静");

/**
 * 页首横幅：左边短线（五个周期的盘面状态，跟图表所选周期联动），右边长线（日线方向背景），长短并列、
 * 谁也不替谁发言；下面是当天的盘面时间线。页面本身是共享缓存的 SSR，这一块由客户端每分钟跟进接口，
 * 页面不可见时不轮询。5 分钟档的突发在页面打开期间新出现时，右下角弹一条通知（页内弹框，不用浏览器
 * 通知权限），点击滚到信号列表。
 */
function TapeBanner({ initial, initialTimeline, initialFrames, stance, selected, onPick }: { initial: TapeData | null; initialTimeline: TapeSegmentView[]; initialFrames: FrameData[]; stance: PageData["stance"]; selected: ChartRange; onPick: (range: ChartRange) => void }) {
  const [tape, setTape] = useState(initial);
  const [timeline, setTimeline] = useState(initialTimeline);
  const [frames, setFrames] = useState(initialFrames);
  const [toast, setToast] = useState<{ up: boolean; move: number; at: string } | null>(null);
  // 页面加载前已发生的突发不弹（横幅本身看得到）；加载后新出现的、或页面隐藏期间出现的才弹。
  const lastJumpAt = useRef(initial?.jumpAt ?? null);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const read = (first = false) => {
      if (!first && document.visibilityState !== "visible") {
        timer = window.setTimeout(read, TAPE_POLL_MS);
        return;
      }
      fetch("/api/v1/market/stance?symbol=XAUUSD")
        .then((r) => (r.ok ? r.json() : null))
        .then((json: { tape?: TapeData | null; timeline?: TapeSegmentView[]; frames?: FrameData[] } | null) => {
          if (alive && json) {
            if (json.tape) {
              setTape(json.tape);
              if (json.tape.state === "jump" && json.tape.jumpAt) {
                if (lastJumpAt.current !== null && json.tape.jumpAt !== lastJumpAt.current) {
                  setToast({ up: json.tape.move30 >= 0, move: json.tape.move30, at: json.tape.jumpAt });
                }
                lastJumpAt.current = json.tape.jumpAt;
              }
            }
            if (json.frames) setFrames(json.frames);
            if (json.timeline) setTimeline(json.timeline);
          }
          timer = window.setTimeout(read, TAPE_POLL_MS);
        })
        .catch(() => { if (alive) timer = window.setTimeout(read, TAPE_POLL_MS); });
    };
    read(true);
    const onVisible = () => {
      if (document.visibilityState === "visible") { if (timer) window.clearTimeout(timer); read(); }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  // 弹框一分钟后自己收起；点击立即收起并滚到信号列表。
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 60_000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const jumping = tape?.state === "jump";
  const up = (tape?.move30 ?? 0) >= 0;
  // 图表不在五个周期上时，下面那行说最短的一档。
  const picked = STRIP.find((s) => s.frame === selected) ?? STRIP[0];
  const pickedFrame = frames.find((f) => f.frame === picked.frame) ?? null;
  const facts: string[] = [];
  if (pickedFrame) {
    facts.push(`${picked.window} ${signed(pickedFrame.move)}%`, `约为同时段常态的 ${Math.abs(pickedFrame.z).toFixed(1)} 倍`);
    if (pickedFrame.frame === "5m" && tape && tape.move60 !== null) facts.push(`近 1 小时 ${signed(tape.move60)}%`);
    if (pickedFrame.rvol !== null) facts.push(`期金成交 ${pickedFrame.rvol.toFixed(1)} 倍常态`);
  }
  const minutes = jumping && tape?.jumpAt ? Math.max(1, Math.round((Date.now() - Date.parse(tape.jumpAt)) / 60_000)) : 0;
  // The first stretch of the day is where the readings begin, not a change: list it only if something was already on.
  const changes = timeline.filter((s, i) => i > 0 || s.state !== "calm").slice(-6);
  const stanceLabel = stance?.stanceLabel ?? ({ bullish: "偏多", bearish: "偏空", range: "震荡" } as Record<string, string>)[stance?.stance ?? ""];
  return (
    <>
      <section className={`mt-4 rounded-card border p-4 ${jumping ? (up ? "border-up/50 bg-up/10" : "border-down/50 bg-down/10") : "border-line-soft bg-surface"}`} aria-live="polite">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="mb-1.5 text-[12px] font-medium tracking-[0.08em] text-ink-4">短线 · 盘面 <span className="font-normal tracking-normal">北京时间，每分钟 · 点周期切换图表</span></p>
            <div className="grid grid-cols-5 gap-1.5">
              {STRIP.map((s) => {
                const f = frames.find((x) => x.frame === s.frame);
                const on = s.frame === selected;
                const tone = !f ? "text-ink-4" : f.state === "jump" ? (falling(f) ? "text-down" : "text-up") : "text-ink";
                return (
                  <button
                    key={s.frame}
                    type="button"
                    aria-pressed={on}
                    title={f ? `${s.window} ${signed(f.move)}% · 约为同时段常态的 ${Math.abs(f.z).toFixed(1)} 倍 · 截至 ${beijingTime(f.asOf)}` : `${s.window}：K 线还不够，积累后显示`}
                    onClick={() => onPick(s.frame)}
                    className={`rounded-tile border px-1.5 py-2 text-left transition-colors sm:px-2 ${on ? "border-accent bg-accent-soft" : "border-line-soft hover:bg-well"}`}
                  >
                    <span className="block text-[11px] text-ink-3">{s.label}</span>
                    <span className={`mt-1 block text-[15px] font-semibold leading-none ${tone}`}>{f ? cellState(f) : "积累中"}</span>
                    <span className={`num mt-1 block text-[12px] leading-none ${f ? (f.move > 0 ? "text-up" : f.move < 0 ? "text-down" : "text-ink-3") : "text-ink-4"}`}>{f ? `${signed(f.move)}%` : "—"}</span>
                  </button>
                );
              })}
            </div>
            {pickedFrame ? (
              <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
                <span className="text-ink">{picked.label}</span> · <span className="num">{facts.join(" · ")}</span>
                <span className="block text-[12px] text-ink-4">
                  {pickedFrame.frame === "5m" && jumping && tape?.jumpAt ? `自 ${beijingTime(tape.jumpAt)} 起 · 已持续 ${minutes} 分钟` : `截至 ${beijingTime(pickedFrame.asOf)} · 表达正在发生什么，不是看多看空`}
                </span>
              </p>
            ) : (
              <p className="mt-2 text-[12.5px] leading-relaxed text-ink-4">行情采集并攒够一天 K 线后，这里每分钟给出各周期的盘面读数：每个周期看最近 6 根 K 线。</p>
            )}
          </div>
          <div className="border-t border-line-soft pt-3 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
            <p className="mb-1 text-[12px] font-medium tracking-[0.08em] text-ink-4">
              长线 · 方向背景 <span className="font-normal tracking-normal">日线口径 {stance?.asOf ? `截至 ${beijingTime(stance.asOf)}` : ""}</span>
            </p>
            {stance ? (
              <>
                <p className="text-[26px] font-bold leading-none text-accent">{stanceLabel}</p>
                <p className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-ink-2">{stance.reasons.join("；")}。</p>
                <p className="mt-1 text-[12px] text-ink-4">技术 {stance.technical.toFixed(2)} · 新闻情绪 {stance.sentiment.toFixed(2)}（±1）· 随日线走</p>
              </>
            ) : (
              <p className="py-2 text-[13px] text-ink-4">数据就绪后每天随关键位一起更新。</p>
            )}
          </div>
        </div>
        {timeline.length > 0 && (
          <div className="mt-3.5 border-t border-line-soft pt-2.5">
            <p className="mb-1.5 text-[12px] font-medium tracking-[0.08em] text-ink-4">今日盘面 <span className="font-normal tracking-normal">5 分钟档的变盘时刻</span></p>
            <div className="flex h-2.5 w-full gap-px overflow-hidden rounded-full">
              {timeline.map((s, i) => (
                <span
                  key={i}
                  className={segmentBand(s)}
                  style={{ flexGrow: Math.max(Date.parse(s.to) - Date.parse(s.from), 60_000), flexBasis: 0 }}
                />
              ))}
            </div>
            <div className="num mt-1 flex justify-between text-[11px] text-ink-4">
              <span>{beijingTime(timeline[0]!.from)} 起</span>
              <span>{beijingTime(timeline.at(-1)!.to)}</span>
            </div>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-4">
              {changes.length > 0 ? changes.map((s) => `${beijingTime(s.from)} ${segmentLabel(s)}`).join(" · ") : "今天至今没有变盘"}
            </p>
          </div>
        )}
      </section>
      {toast && (
        <button
          onClick={() => { setToast(null); document.getElementById("advisories")?.scrollIntoView({ behavior: "smooth", block: "start" }); }}
          className={`fixed bottom-4 right-4 z-50 max-w-[300px] cursor-pointer rounded-card border p-3 text-left shadow-lg ${toast.up ? "border-up/50" : "border-down/50"} bg-surface`}
        >
          <p className={`text-[15px] font-semibold ${toast.up ? "text-up" : "text-down"}`}>盘面突发 · {toast.up ? "急涨" : "急跌"} {Math.abs(toast.move).toFixed(2)}%</p>
          <p className="mt-0.5 text-[12px] text-ink-3">近 30 分钟 · 自 {beijingTime(toast.at)} 起 · 点击查看信号</p>
        </button>
      )}
    </>
  );
}


export default function MarketPage() {
  const data = useLoaderData() as PageData;
  const [symbol, setSymbol] = useState("XAUUSD");
  // 图表所选周期由页面持有：盘面横幅的五格与经典信号表的列跟着它标记，点格子也会切图表。
  const [range, setRange] = useState<ChartRange>("1m");
  const [levels, setLevels] = useState<PageData["levels"]>(data.levels);
  const [levelsDay, setLevelsDay] = useState(data.day);
  const symbolMeta = CHART_SYMBOLS.find((s) => s.key === symbol)!;
  // 切品种或首次进入：非默认品种客户端拉取（页面本身仍是共享缓存的 SSR）。
  useEffect(() => {
    if (symbol === "XAUUSD") { setLevels(data.levels); setLevelsDay(data.day); return; }
    let alive = true;
    fetch(`/api/v1/market/levels?symbol=${symbol}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { levels: PageData["levels"]; day: string | null } | null) => {
        if (alive && json) { setLevels(json.levels); setLevelsDay(json.day); }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [symbol, data.levels, data.day]);
  const stanceLabel = data.stance?.stanceLabel ?? ({ bullish: "偏多", bearish: "偏空", range: "震荡" } as Record<string, string>)[data.stance?.stance ?? ""];
  return (
    <div className="mx-auto w-full max-w-[1100px] px-4 pb-16 pt-5 lg:px-6">
      <header className="mb-5">
        <h1 className="text-[22px] font-bold text-ink">黄金行情</h1>
        <p className="mt-1 text-[13.5px] text-ink-3">伦敦金现、COMEX 期金、伦敦银现、国内金价与驱动品种的实时报价；关键位与信号由规则自动计算。</p>
      </header>

      <QuoteCards />

      <TapeBanner initial={data.tape} initialTimeline={data.timeline} initialFrames={data.frames} stance={data.stance} selected={range} onPick={setRange} />

      <div className="mt-4 flex gap-1" role="tablist" aria-label="品种">
        {CHART_SYMBOLS.map((s) => (
          <button
            key={s.key}
            role="tab"
            aria-selected={s.key === symbol}
            onClick={() => setSymbol(s.key)}
            className={`min-h-7 rounded-full px-3 text-[13px] transition-colors ${s.key === symbol ? "bg-accent-soft font-medium text-accent" : "text-ink-3 hover:bg-well"}`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* Tracks that may shrink to nothing: the chart's SVG carries a pixel width, and a track with an
          automatic minimum would keep it after the viewport got narrower (a phone turned upright). */}
      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 @[760px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Chart symbol={symbol} range={range} onRangeChange={setRange} />

        <section className="card p-4">
          <h2 className="mb-3 text-[15px] font-semibold text-ink">{symbolMeta.label}关键位 {levelsDay ? <span className="text-[12px] font-normal text-ink-4">{levelsDay}</span> : null}</h2>
          {levels ? (
            <div className="space-y-2 text-[13.5px]">
              {levels.resistance.slice().reverse().map((l) => (
                <p key={`r${l.price}`} className="flex justify-between gap-3 border-b border-line-soft pb-1.5">
                  <span className="text-ink-3">{levelKind(l)}</span>
                  <span className="tabular-nums text-ink">{Number(l.price).toFixed(2)}</span>
                </p>
              ))}
              <p className="flex justify-between border-b border-line pb-1.5">
                <span className="font-medium text-accent">参考价</span>
                <span className="tabular-nums font-semibold text-ink">{Number(levels.reference).toFixed(2)}</span>
              </p>
              {levels.support.map((l) => (
                <p key={`s${l.price}`} className="flex justify-between gap-3 border-b border-line-soft pb-1.5">
                  <span className="text-ink-3">{levelKind(l)}</span>
                  <span className="tabular-nums text-ink">{Number(l.price).toFixed(2)}</span>
                </p>
              ))}
              {levels.pivot != null && (
                <p className="flex justify-between">
                  <span className="text-ink-3">今日枢轴点</span>
                  <span className="tabular-nums text-ink">{Number(levels.pivot).toFixed(2)}</span>
                </p>
              )}
            </div>
          ) : (
            <EmptyState title="还没有关键位数据">日线数据就绪后每天 07:00（北京时间）出快照。</EmptyState>
          )}
        </section>
      </div>

      {/* 经典信号表与盘面横幅一样只读伦敦金现；切到别的品种时收起。 */}
      {symbol === "XAUUSD" && <Setups data={data.setups} selected={range} onPick={(frame) => setRange((current) => (isChartRange(frame) ? frame : current))} />}

      <Drivers data={data.drivers} />

      <Macro data={data.macro} />

      <Related data={data.macro} />

      <div id="advisories">
        <Advisories items={data.advisories} performance={data.performance} />
      </div>

      <p className="mt-6 text-[12px] leading-relaxed text-ink-4">
        本页报价与关键点由程序依据公开行情数据自动计算，可能有延迟、错误或中断，仅供参考，不构成任何投资建议。数据来源：{data.day ? "东方财富、新浪财经" : "东方财富、新浪财经"}（配置付费源时含 GoldAPI/metals.dev）。最后更新 {beijingStamp(new Date())}。
      </p>
    </div>
  );
}
