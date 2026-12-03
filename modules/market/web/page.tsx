// /market — the price panel: live quote cards (client-polled), the XAU chart, the day's key levels
// and stance, the recent advisories, and the disclaimer everywhere. Server loader carries only the
// slowly changing parts (levels, stance, advisories); prices never sit in a shared cache.
import { useLoaderData } from "react-router";
import { SEO_TITLES, subjectAfter } from "@aihot/site";
import { beijingStamp } from "@aihot/contracts/time";
import { cachedPage, loadOr404, pageHeaders } from "@aihot/web/lib/api.server";
import { pageReuse } from "@aihot/web/lib/page-reuse";
import { pageMeta, breadcrumbLd } from "@aihot/web/lib/seo";
import type { Screen } from "@aihot/web/components/shell/screens";
import { EmptyState } from "@aihot/web/components/ui/Page";
import { Chart } from "./Chart";
import { QuoteCards } from "./QuoteCards";
import { Advisories } from "./Advisories";
import { Drivers } from "./Drivers";
import { Macro } from "./Macro";

export const handle: Screen = { tab: "market", name: "行情" };
export { pageHeaders as headers };
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

interface PageData {
  levels: {
    reference: number;
    resistance: Array<{ price: number; kind: string }>;
    support: Array<{ price: number; kind: string }>;
    pivot: number | null;
  } | null;
  metrics: Record<string, number | null> | null;
  day: string | null;
  stance: { stance: string; stanceLabel: string; technical: number; sentiment: number; reasons: string[] } | null;
  advisories: Array<{ id: number; title: string; comment: string | null; body: string; occurredAt: string; strength: number }>;
  macro: { updated: string | null; rates: Array<{ key: string; label: string; unit: string; latest: number; delta: number | null; note: string }>; cot: { key: string; label: string; unit: string; latest: number; delta: number | null; note: string } | null; nextEvents: Array<{ day: string; label: string; exact: boolean }> } | null;
  drivers: { bullish: number; bearish: number; neutral: number; items: Array<{ articleId: string; title: string; direction: "bullish" | "bearish" | "neutral"; drivers: string[]; classifiedAt: string }> } | null;
}

export async function loader({ request }: { request: Request }) {
  const [levelsBody, stanceBody, advisoriesBody, driversBody, macroBody] = await Promise.all([
    loadOr404<{ levels: PageData["levels"]; metrics: PageData["metrics"]; day: string | null }>("/api/v1/market/levels?symbol=XAUUSD", { signal: request.signal }),
    loadOr404<{ stance: PageData["stance"] }>("/api/v1/market/stance?symbol=XAUUSD", { signal: request.signal }),
    loadOr404<{ advisories: PageData["advisories"] }>("/api/v1/market/advisories?limit=20", { signal: request.signal }),
    loadOr404<{ drivers: PageData["drivers"] }>("/api/v1/market/drivers", { signal: request.signal }),
    loadOr404<PageData["macro"]>("/api/v1/market/macro", { signal: request.signal }),
  ]);
  return cachedPage(30, {
    levels: levelsBody.levels, metrics: levelsBody.metrics, day: levelsBody.day,
    stance: stanceBody.stance, advisories: advisoriesBody.advisories, drivers: driversBody.drivers, macro: macroBody ?? null,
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

export default function MarketPage() {
  const data = useLoaderData() as PageData;
  const stanceLabel = data.stance?.stanceLabel ?? ({ bullish: "偏多", bearish: "偏空", range: "震荡" } as Record<string, string>)[data.stance?.stance ?? ""];
  return (
    <div className="mx-auto w-full max-w-[1100px] px-4 pb-16 pt-5 lg:px-6">
      <header className="mb-5">
        <h1 className="text-[22px] font-bold text-ink">黄金行情</h1>
        <p className="mt-1 text-[13.5px] text-ink-3">伦敦金现、COMEX 期金、国内金价与驱动品种的实时报价；关键位与信号由规则自动计算。</p>
      </header>

      <QuoteCards />

      <div className="mt-4 grid gap-4 @[760px]:grid-cols-[1.2fr_1fr]">
        <Chart symbol="XAUUSD" />

        <section className="card p-4">
          <h2 className="mb-3 text-[15px] font-semibold text-ink">关键位 {data.day ? <span className="text-[12px] font-normal text-ink-4">{data.day}</span> : null}</h2>
          {data.levels ? (
            <div className="space-y-2 text-[13.5px]">
              {data.levels.resistance.slice().reverse().map((l) => (
                <p key={`r${l.price}`} className="flex justify-between border-b border-line-soft pb-1.5">
                  <span className="text-ink-3">{l.kind}</span>
                  <span className="tabular-nums text-ink">{Number(l.price).toFixed(2)}</span>
                </p>
              ))}
              <p className="flex justify-between border-b border-line pb-1.5">
                <span className="font-medium text-accent">参考价</span>
                <span className="tabular-nums font-semibold text-ink">{Number(data.levels.reference).toFixed(2)}</span>
              </p>
              {data.levels.support.map((l) => (
                <p key={`s${l.price}`} className="flex justify-between border-b border-line-soft pb-1.5">
                  <span className="text-ink-3">{l.kind}</span>
                  <span className="tabular-nums text-ink">{Number(l.price).toFixed(2)}</span>
                </p>
              ))}
              {data.levels.pivot != null && (
                <p className="flex justify-between">
                  <span className="text-ink-3">今日枢轴点</span>
                  <span className="tabular-nums text-ink">{Number(data.levels.pivot).toFixed(2)}</span>
                </p>
              )}
            </div>
          ) : (
            <EmptyState title="还没有关键位数据">日线数据就绪后每天 07:00（北京时间）出快照。</EmptyState>
          )}
        </section>
      </div>

      <section className="card mt-4 p-4">
        <h2 className="mb-2 text-[15px] font-semibold text-ink">综合倾向 {data.stance ? <span className="text-[12px] font-normal text-ink-4">{data.day}</span> : null}</h2>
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

      <Advisories items={data.advisories} />

      <p className="mt-6 text-[12px] leading-relaxed text-ink-4">
        本页报价与关键点由程序依据公开行情数据自动计算，可能有延迟、错误或中断，仅供参考，不构成任何投资建议。数据来源：{data.day ? "东方财富、新浪财经" : "东方财富、新浪财经"}（配置付费源时含 GoldAPI/metals.dev）。最后更新 {beijingStamp(new Date())}。
      </p>
    </div>
  );
}
