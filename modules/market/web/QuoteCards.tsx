// The quote cards at the top of /market: every followed symbol, polled client-side every 10 s
// while visible, change coloured red-up/green-down (Chinese convention). SSR renders placeholders
// that hydrate into live values.
import { useEffect, useState } from "react";

interface Quote {
  symbol: string;
  name: string;
  unit: string;
  digits: number;
  role: string;
  price: number;
  changePercent: number | null;
  quoteAt: string;
  fetchedAt: string;
  sourceName: string;
  delayed: boolean;
}

const POLL_MS = 10_000;

export function QuoteCards() {
  const [quotes, setQuotes] = useState<Quote[]>([]);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    // The first read always runs (a hidden tab must still show data); later polls wait for visibility.
    const read = (first = false) => {
      if (!first && document.visibilityState !== "visible") {
        timer = window.setTimeout(read, POLL_MS);
        return;
      }
      fetch("/api/v1/market/quotes")
        .then((r) => (r.ok ? r.json() : null))
        .then((json: { quotes?: Quote[] } | null) => {
          if (alive && json?.quotes) setQuotes(json.quotes);
          timer = window.setTimeout(read, POLL_MS);
        })
        .catch(() => { if (alive) timer = window.setTimeout(read, POLL_MS); });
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
  if (!quotes.length) {
    return <div className="card p-4 text-[13px] text-ink-4">正在读取报价…（若长时间为空，行情采集尚未开始）</div>;
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {quotes.map((q) => (
        <div key={q.symbol} className="card p-4">
          <div className="flex items-baseline justify-between">
            <span className="text-[13px] text-ink-3">{q.name}</span>
            {q.delayed && <span className="text-[11px] text-ink-4">延迟</span>}
          </div>
          <p className="mt-1 text-[22px] font-bold tabular-nums text-ink">
            {q.price.toFixed(q.digits)}
            {q.unit && <span className="ml-1 text-[12px] font-normal text-ink-4">{q.unit}</span>}
          </p>
          <p className={`mt-0.5 text-[13px] tabular-nums ${q.changePercent === null ? "text-ink-4" : q.changePercent >= 0 ? "text-up" : "text-down"}`}>
            {q.changePercent === null ? "—" : `${q.changePercent >= 0 ? "+" : ""}${q.changePercent.toFixed(2)}%`}
          </p>
          <p className="mt-1 text-[11px] text-ink-4">{q.sourceName}</p>
        </div>
      ))}
    </div>
  );
}
