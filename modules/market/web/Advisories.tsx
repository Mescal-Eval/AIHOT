// The advisories list on /market: recent key-point events with the model's comment when one was
// written, newest first. Server-rendered from the page loader (refreshed with the page).
interface Advisory {
  id: number;
  title: string;
  comment: string | null;
  body: string;
  occurredAt: string;
  strength: number;
}

const STRENGTH_LABEL = ["", "关注", "信号", "重要"];

export function Advisories({ items }: { items: Advisory[] }) {
  return (
    <section className="card mt-4 p-4">
      <h2 className="mb-3 text-[15px] font-semibold text-ink">关键点信号</h2>
      {items.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-ink-4">还没有触发过信号。触发条件包括：突破或跌破关键位、均线交叉、RSI 极值、波动骤升、单日大幅波动等。</p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {items.map((a) => (
            <li key={a.id} className="py-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-[14px] font-medium text-ink">{a.title}</p>
                <span className="shrink-0 text-[11px] text-ink-4">{STRENGTH_LABEL[a.strength] ?? ""}</span>
              </div>
              <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{a.comment ?? a.body}</p>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 border-t border-line-soft pt-2 text-[12px] text-ink-4">信号由规则自动计算，不构成投资建议；RSS 订阅：<a href="/feed/market.xml" className="underline-offset-2 hover:underline">/feed/market.xml</a></p>
    </section>
  );
}
