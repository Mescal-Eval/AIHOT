// /market — the price panel: live quote cards (client-polled), the XAU chart, the day's key levels
// and stance, the recent advisories, and the disclaimer everywhere. Server loader carries only the
// slowly changing parts (levels, stance, advisories); prices never sit in a shared cache.
import { useLoaderData } from "react-router";
import { useEffect, useState } from "react";
import { SEO_TITLES, subjectAfter } from "@aihot/site";
import { beijingStamp, beijingTime } from "@aihot/contracts/time";
import { cachedPage, loadOr404, pageHeaders } from "@aihot/web/lib/api.server";
import { pageReuse } from "@aihot/web/lib/page-reuse";
import { pageMeta, breadcrumbLd } from "@aihot/web/lib/seo";
import type { Screen } from "@aihot/web/components/shell/screens";
import { EmptyState } from "@aihot/web/components/ui/Page";
import { Chart } from "./Chart";
import { QuoteCards } from "./QuoteCards";
import { Advisories, type Performance } from "./Advisories";
import { Drivers } from "./Drivers";
import { Macro, type MacroData } from "./Macro";
import { Related } from "./Related";

export const handle: Screen = { tab: "market", name: "行情" };
export { pageHeaders as headers };
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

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
  advisories: Array<{ id: number; title: string; comment: string | null; body: string; occurredAt: string; strength: number }>;
  macro: MacroData | null;
  performance: Performance | null;
  drivers: { bullish: number; bearish: number; neutral: number; items: Array<{ articleId: string; title: string; direction: "bullish" | "bearish" | "neutral"; drivers: string[]; classifiedAt: string }> } | null;
}

export async function loader({ request }: { request: Request }) {
  const [levelsBody, stanceBody, advisoriesBody, driversBody, performanceBody, macroBody] = await Promise.all([
    loadOr404<{ levels: PageData["levels"]; metrics: PageData["metrics"]; day: string | null }>("/api/v1/market/levels?symbol=XAUUSD", { signal: request.signal }),
    loadOr404<{ stance: PageData["stance"] }>("/api/v1/market/stance?symbol=XAUUSD", { signal: request.signal }),
    loadOr404<{ advisories: PageData["advisories"] }>("/api/v1/market/advisories?limit=20", { signal: request.signal }),
    loadOr404<{ drivers: PageData["drivers"] }>("/api/v1/market/drivers", { signal: request.signal }),
    loadOr404<PageData["performance"]>("/api/v1/market/performance?days=30", { signal: request.signal }),
    loadOr404<PageData["macro"]>("/api/v1/market/macro", { signal: request.signal }),
  ]);
  return cachedPage(30, {
    levels: levelsBody.levels, metrics: levelsBody.metrics, day: levelsBody.day,
    stance: stanceBody.stance, advisories: advisoriesBody.advisories, drivers: driversBody.drivers, macro: macroBody ?? null, performance: performanceBody ?? null,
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

// 品种切换只换 图表与关键位（各自客户端按品种拉取）；综合倾向与驱动始终基于伦敦金现。
const CHART_SYMBOLS = [
  { key: "XAUUSD", label: "伦敦金现" },
  { key: "GC", label: "COMEX 期金" },
  { key: "XAGUSD", label: "伦敦银现" },
  { key: "AU0", label: "沪金主连" },
  { key: "AU9999", label: "黄金9999" },
] as const;

/** A level's name, with the round number beside it when the line and the number sit together. */
const levelKind = (l: { kind: string; near?: number }) => (l.near != null ? `${l.kind}（近 ${l.near} 关口）` : l.kind);

export default function MarketPage() {
  const data = useLoaderData() as PageData;
  const [symbol, setSymbol] = useState("XAUUSD");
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
        <Chart symbol={symbol} />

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

      <section className="card mt-4 p-4">
        <h2 className="mb-2 text-[15px] font-semibold text-ink">综合倾向 {data.stance ? <span className="text-[12px] font-normal text-ink-4">{data.stance.asOf ? `截至 ${beijingTime(data.stance.asOf)}` : data.day}</span> : null}</h2>
        {data.stance ? (
          <div>
            <p className="text-[15px] font-semibold text-accent">{stanceLabel}</p>
            <p className="mt-1 text-[13.5px] leading-relaxed text-ink-2">{data.stance.reasons.join("；")}。</p>
            <p className="mt-1 text-[12px] text-ink-4">技术 {data.stance.technical.toFixed(2)} · 新闻情绪 {data.stance.sentiment.toFixed(2)}（满分为 ±1）</p>
          </div>
        ) : (
          <EmptyState title="还没有倾向快照">数据就绪后每天随关键位一起更新。</EmptyState>
        )}
      </section>

      <Drivers data={data.drivers} />

      <Macro data={data.macro} />

      <Related data={data.macro} />

      <Advisories items={data.advisories} performance={data.performance} />

      <p className="mt-6 text-[12px] leading-relaxed text-ink-4">
        本页报价与关键点由程序依据公开行情数据自动计算，可能有延迟、错误或中断，仅供参考，不构成任何投资建议。数据来源：{data.day ? "东方财富、新浪财经" : "东方财富、新浪财经"}（配置付费源时含 GoldAPI/metals.dev）。最后更新 {beijingStamp(new Date())}。
      </p>
    </div>
  );
}
