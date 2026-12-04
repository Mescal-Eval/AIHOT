// The homepage quote strip (WebModule.root.Top): the gold symbols' live prices, polled client-side
// every 10 s while the page is visible (quotes never enter a shared-cached page's loader). Pages
// other than the home render nothing. Chinese market convention: red is up, green is down.
import { useEffect, useState } from "react";
import { useLocation } from "react-router";

interface Quote {
  symbol: string;
  name: string;
  price: number;
  digits: number;
  changePercent: number | null;
  delayed: boolean;
}

const POLL_MS = 10_000;
const STRIP_SYMBOLS = ["XAUUSD", "GC", "AU0", "DXY"];

export function QuoteStrip() {
  const { pathname } = useLocation();
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const home = pathname === "/";
  useEffect(() => {
    if (!home) return;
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
          if (alive && json?.quotes) {
            // The site's order, not the API's: London gold leads.
            const at = (q: Quote) => {
              const i = STRIP_SYMBOLS.indexOf(q.symbol);
              return i === -1 ? STRIP_SYMBOLS.length : i;
            };
            setQuotes(json.quotes.filter((q) => STRIP_SYMBOLS.includes(q.symbol)).sort((a, b) => at(a) - at(b)));
          }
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
  }, [home]);
  if (!home || !quotes.length) return null;
  return (
    <div className="border-b border-line bg-surface-2">
      <nav aria-label="黄金行情" className="mx-auto flex max-w-[1536px] flex-wrap items-baseline gap-x-6 gap-y-1 px-4 py-2 lg:px-6">
        {quotes.map((q) => (
          <span key={q.symbol} className="inline-flex items-baseline gap-1.5 whitespace-nowrap text-[13px]">
            <span className="text-ink-3">{q.name}</span>
            <span className="font-semibold tabular-nums text-ink">{q.price.toFixed(q.digits)}</span>
            {q.changePercent !== null && (
              <span className={`tabular-nums ${q.changePercent >= 0 ? "text-up" : "text-down"}`}>
                {q.changePercent >= 0 ? "↑" : "↓"} {Math.abs(q.changePercent).toFixed(2)}%
              </span>
            )}
          </span>
        ))}
        <span className="text-[12px] text-ink-4">报价可能有延迟 · <a href="/market" className="underline-offset-2 hover:underline">行情面板</a></span>
      </nav>
    </div>
  );
}
