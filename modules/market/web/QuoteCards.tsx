// The quote cards at the top of /market: the metals and the drivers, polled client-side every 10 s
// while visible, change coloured red-up/green-down (Chinese convention). SSR renders placeholders
// that hydrate into live values. Order is what the page is about first — London gold, then COMEX —
// then the domestic prices, then the drivers; the two leads get the big cards and the rest one
// compact row, so the chart stays above the fold on a laptop screen.
import { useEffect, useState } from "react";

interface Quote {
  symbol: string;
  name: string;
  unit: string;
  digits: number;
  role: string;
  price: number;
  open: number | null;
  high: number | null;
  low: number | null;
  changePercent: number | null;
  quoteAt: string;
  fetchedAt: string;
  sourceName: string;
  delayed: boolean;
}

const POLL_MS = 10_000;
const ORDER = ["XAUUSD", "GC", "AU0", "AU9999", "DXY", "US10Y", "USDCNY"];

const changeText = (q: Quote) => (q.changePercent === null ? "—" : `${q.changePercent >= 0 ? "+" : ""}${q.changePercent.toFixed(2)}%`);
const changeTone = (q: Quote) => (q.changePercent === null ? "text-ink-4" : q.changePercent >= 0 ? "text-up" : "text-down");
const unitText = (q: Quote) => (q.unit ? <span className="ml-1 text-[12px] font-normal text-ink-4">{q.unit}</span> : null);

function BigCard({ q }: { q: Quote }) {
  return (
    <div className="card p-4">
      <div className="flex items-baseline justify-between">
        <span className="text-[13px] text-ink-3">{q.name}</span>
        {q.delayed && <span className="text-[11px] text-ink-4">延迟</span>}
      </div>
      <p className="mt-1 text-[28px] font-bold leading-none tabular-nums text-ink">
        {q.price.toFixed(q.digits)}
        {unitText(q)}
      </p>
      <p className={`mt-2 text-[14px] font-medium tabular-nums ${changeTone(q)}`}>{changeText(q)}</p>
      {q.high !== null && q.low !== null && (
        <p className="mt-1 text-[12px] tabular-nums text-ink-4">高 {q.high.toFixed(q.digits)} · 低 {q.low.toFixed(q.digits)}</p>
      )}
      <p className="mt-1 text-[11px] text-ink-4">{q.sourceName}</p>
    </div>
  );
}

function CompactCard({ q }: { q: Quote }) {
  return (
    <div className="card min-w-[136px] flex-1 px-3.5 py-2.5 sm:min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[12.5px] text-ink-3">{q.name}</span>
        {q.delayed && <span className="shrink-0 text-[11px] text-ink-4">延迟</span>}
      </div>
      <p className="mt-0.5 text-[17px] font-semibold tabular-nums text-ink">
        {q.price.toFixed(q.digits)}
        {unitText(q)}
      </p>
      <p className={`text-[12.5px] tabular-nums ${changeTone(q)}`}>{changeText(q)}</p>
    </div>
  );
}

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
  // The ETFs and miners have their own panel (Related); the metals and drivers are what these cards carry.
  const priced = quotes.filter((q) => q.role !== "etf" && q.role !== "stock");
  if (!priced.length) {
    return <div className="card p-4 text-[13px] text-ink-4">正在读取报价…（若长时间为空，行情采集尚未开始）</div>;
  }
  const rank = (q: Quote) => {
    const at = ORDER.indexOf(q.symbol);
    return at === -1 ? ORDER.length : at;
  };
  const [hero, second, ...rest] = [...priced].sort((a, b) => rank(a) - rank(b));
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {hero && <BigCard q={hero} />}
        {second && <BigCard q={second} />}
      </div>
      {rest.length > 0 && (
        // Phones: one row that scrolls sideways; wider screens: a grid under the leads, one row
        // of equal cells from the laptop width up.
        <div className="mt-3 flex gap-3 overflow-x-auto pb-1 sm:grid sm:grid-cols-3 lg:auto-cols-fr lg:grid-flow-col">
          {rest.map((q) => (
            <CompactCard key={q.symbol} q={q} />
          ))}
        </div>
      )}
    </>
  );
}
