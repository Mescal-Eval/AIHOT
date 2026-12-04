// The "quant reference" card on /market: the macro anchors a gold price read is actually judged
// on — the 10-year real yield, breakeven inflation and CFTC managed-money positioning — each with
// its one-line note, plus the upcoming macro events calendar. Server-rendered from the page loader.
interface MacroSeries {
  key: string;
  label: string;
  unit: string;
  latest: number;
  delta: number | null;
  note: string;
}

export interface MacroData {
  updated: string | null;
  rates: MacroSeries[];
  cot: MacroSeries | null;
  premium: { percent: number; au0: number; implied: number; note: string } | null;
  /** The gold/silver ratio and the gold ETFs' shares (the Related panel reads these). */
  ratio?: { value: number; changePercent: number | null; percentile: number | null; note: string } | null;
  etfs?: Array<{ symbol: string; name: string; shares: number; day: string; previousDay: string | null; changePercent: number | null }>;
  nextEvents: Array<{ day: string; label: string; exact: boolean; beijing: { day: string; time: string } }>;
}

const fmtSeries = (s: MacroSeries) =>
  s.key === "shfe_premium" ? `${s.latest > 0 ? "+" : ""}${s.latest.toFixed(2)}`
  : s.latest.toFixed(s.key === "real_yield_10y" || s.key === "breakeven_10y" ? 2 : 0);

const fmtDelta = (s: MacroSeries) => {
  if (s.delta === null) return "";
  if (s.key === "cot_net_long") return `${s.delta > 0 ? "+" : ""}${s.delta.toLocaleString("en-US")} 手/周`;
  return `${s.delta > 0 ? "+" : ""}${s.delta} bp/日`;
};

export function Macro({ data }: { data: MacroData | null }) {
  // The premium leads: it is the one reading here the free terminals do not carry.
  const premium = data?.premium
    ? { key: "shfe_premium", label: "沪金溢价（沪金主连对国际价）", unit: "%", latest: data.premium.percent, delta: null, note: data.premium.note }
    : null;
  const rows = data ? [...(premium ? [premium] : []), ...data.rates, ...(data.cot ? [data.cot] : [])] : [];
  return (
    <section className="card mt-4 p-4">
      <h2 className="mb-3 text-[15px] font-semibold text-ink">量化参考 <span className="text-[12px] font-normal text-ink-4">宏观锚与机构仓位</span></h2>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-ink-4">宏观数据尚未就绪。实际利率每日更新，COT 仓位每周五发布（次日起可查）。</p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {rows.map((s) => (
            <li key={s.key} className="py-2.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[13.5px] text-ink-2">{s.label}</span>
                <span className="text-[14px] font-semibold tabular-nums text-ink">
                  {fmtSeries(s)}<span className="ml-1 text-[11px] font-normal text-ink-4">{s.unit}</span>
                </span>
              </div>
              <p className="mt-0.5 text-[12px] text-ink-4">
                {s.delta !== null && <span className="mr-2 tabular-nums">{fmtDelta(s)}</span>}
                {s.note}
              </p>
            </li>
          ))}
        </ul>
      )}
      {data?.nextEvents?.length ? (
        <div className="mt-3 border-t border-line-soft pt-2.5">
          <p className="mb-1 text-[12px] font-medium text-ink-3">接下来看什么 <span className="font-normal text-ink-4">北京时间</span></p>
          <ul className="space-y-1">
            {data.nextEvents.map((e) => (
              <li key={e.beijing.day + e.label} className="flex items-baseline gap-2 text-[13px]">
                <span className="tabular-nums text-ink">{e.beijing.day.slice(5).replace("-", "/")} <span className="text-ink-2">{e.beijing.time}</span></span>
                <span className="text-ink-3">{e.label}</span>
                {!e.exact && <span className="text-[11px] text-ink-4">预计</span>}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="mt-3 border-t border-line-soft pt-2 text-[12px] text-ink-4">
        实际利率与盈亏通胀来自 FRED（日度），COT 仓位来自 CFTC 周报（覆盖周二仓位、周五发布），沪金溢价由实时报价换算。数据解读由规则生成，仅供参考。
      </p>
    </section>
  );
}
