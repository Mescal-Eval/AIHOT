// The "today's drivers" card on /market: how the last day's selected gold news leans, per the
// sentiment classifier, with each article's driver phrases. Server-rendered from the page loader.
interface DriversData {
  bullish: number;
  bearish: number;
  neutral: number;
  items: Array<{ articleId: string; title: string; direction: "bullish" | "bearish" | "neutral"; drivers: string[]; classifiedAt: string }>;
}

const ARROW = { bullish: "▲", bearish: "▼", neutral: "◆" } as const;
const LABEL = { bullish: "利多", bearish: "利空", neutral: "中性" } as const;
const COLOR = { bullish: "text-up", bearish: "text-down", neutral: "text-ink-3" } as const;

export function Drivers({ data }: { data: DriversData | null }) {
  const total = data ? data.bullish + data.bearish + data.neutral : 0;
  return (
    <section className="card mt-4 p-4">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="text-[15px] font-semibold text-ink">今日驱动 <span className="text-[12px] font-normal text-ink-4">近 24 小时入选新闻</span></h2>
        {total > 0 && (
          <p className="text-[13px] tabular-nums">
            <span className="font-semibold text-up">利多 {data!.bullish}</span>
            <span className="mx-1.5 text-ink-4">·</span>
            <span className="font-semibold text-down">利空 {data!.bearish}</span>
            {data!.neutral > 0 && <span className="ml-1.5 text-ink-4">中性 {data!.neutral}</span>}
          </p>
        )}
      </div>
      {!data || total === 0 ? (
        <p className="py-6 text-center text-[13px] text-ink-4">还没有分类过的入选新闻。精选产生后，情绪分类会在几分钟内给出驱动方向。</p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {data.items.slice(0, 8).map((item) => (
            <li key={item.articleId} className="py-2.5">
              <div className="flex items-baseline gap-2">
                <span aria-hidden="true" className={`shrink-0 text-[12px] ${COLOR[item.direction]}`}>{ARROW[item.direction]}</span>
                <a href={`/items/${item.articleId}`} className="min-w-0 flex-1 truncate text-[14px] text-ink transition-colors hover:text-accent">
                  {item.title}
                </a>
                <span className={`shrink-0 text-[12px] ${COLOR[item.direction]}`}>{LABEL[item.direction]}</span>
              </div>
              {item.drivers.length > 0 && (
                <p className="mt-0.5 pl-5 text-[12px] text-ink-4">{item.drivers.join(" · ")}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 border-t border-line-soft pt-2 text-[12px] text-ink-4">方向由模型对入选新闻自动分类，仅供参考，不构成投资建议。</p>
    </section>
  );
}
