// Gold next to what else trades on it: the gold/silver ratio, the A-share gold ETFs (price and
// shares outstanding, a domestic-demand read) and the gold miners. Prices are polled client-side
// every half minute while the page is visible (shared pages carry no live prices); where the ratio
// sits in its last year and the ETF shares come with the page, in the macro snapshot.
import { useEffect, useState } from "react";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import type { MacroData } from "./Macro";

interface Quote {
  symbol: string;
  name: string;
  unit: string;
  digits: number;
  role: string;
  price: number;
  changePercent: number | null;
  delayed: boolean;
  quoteAt: string;
}

const POLL_MS = 30_000;
/** The ETFs and miners are polled every five minutes; a quote further behind the newest came from an earlier round. */
const BEHIND_MS = 5 * 60_000;

const pct = (value: number | null) => (value === null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(2)}%`);
const tone = (value: number | null) => (value === null ? "text-ink-4" : value > 0 ? "text-up" : value < 0 ? "text-down" : "text-ink-3");
const monthDay = (day: string) => day.slice(5).replace("-", "/");
/** Beijing clock of a quote; another day's carries its date. */
const quoteClock = (ms: number) => `${beijingDate(ms) === beijingDate(Date.now()) ? "" : `${beijingDate(ms).slice(5)} `}${beijingTime(ms)}`;

export function Related({ data }: { data: MacroData | null }) {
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
  const quote = (symbol: string) => quotes.find((q) => q.symbol === symbol);
  // The ratio off the two polled prices; the snapshot's until both quotes are in.
  const gold = quote("XAUUSD");
  const silver = quote("XAGUSD");
  const ratio = gold && silver ? gold.price / silver.price : (data?.ratio?.value ?? null);
  const etfs = quotes.filter((q) => q.role === "etf");
  const stocks = quotes.filter((q) => q.role === "stock");
  // A quote the source refused leaves the older one in place: each block says when its prices are from,
  // and one more than a poll behind the newest shows its own time.
  const newest = (list: Quote[]) => (list.length ? Math.max(...list.map((q) => Date.parse(q.quoteAt))) : null);
  const etfAt = newest(etfs);
  const stockAt = newest(stocks);
  const behind = (q: Quote, newestAt: number | null) => newestAt !== null && newestAt - Date.parse(q.quoteAt) > BEHIND_MS;
  const clock = (q: Quote) => <span className="ml-1.5 text-[11px] tabular-nums text-ink-4">{quoteClock(Date.parse(q.quoteAt))}</span>;
  const moves = stocks.flatMap((q) => (q.changePercent === null ? [] : [q.changePercent]));
  const average = moves.length ? moves.reduce((a, b) => a + b, 0) / moves.length : null;
  if (ratio === null && !etfs.length && !stocks.length) return null;
  return (
    <section className="card mt-4 p-4">
      <h2 className="mb-3 text-[15px] font-semibold text-ink">金银比 · 黄金ETF · 黄金股 <span className="text-[12px] font-normal text-ink-4">资金与关联品种</span></h2>
      <div className="grid gap-x-10 gap-y-4 sm:grid-cols-2">
        <div>
          <p className="mb-1 text-[12px] font-medium tracking-[0.08em] text-ink-4">金银比 <span className="font-normal tracking-normal">伦敦金现 ÷ 伦敦银现</span></p>
          {ratio !== null ? (
            <>
              <p className="flex flex-wrap items-baseline gap-x-3">
                <span className="text-[28px] font-bold leading-none tabular-nums text-ink">{ratio.toFixed(2)}</span>
                <span className={`text-[13px] font-medium tabular-nums ${tone(data?.ratio?.changePercent ?? null)}`}>当日 {pct(data?.ratio?.changePercent ?? null)}</span>
              </p>
              <p className="mt-2 text-[12.5px] text-ink-3">{data?.ratio?.note || "近一年分位待日线历史补齐后给出。"}</p>
            </>
          ) : (
            <p className="py-2 text-[13px] text-ink-4">伦敦银报价尚未入库。</p>
          )}
          <p className="mt-2 text-[12.5px] text-ink-3">
            <span className="text-ink-2">伦敦银现</span>
            {silver ? (
              <> <span className="tabular-nums text-ink">{silver.price.toFixed(silver.digits)}</span> <span className={`tabular-nums ${tone(silver.changePercent)}`}>{pct(silver.changePercent)}</span></>
            ) : " —"}
          </p>
        </div>

        <div>
          <p className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-[12px] font-medium tracking-[0.08em] text-ink-4">
            <span>黄金ETF <span className="font-normal tracking-normal">份额与申赎</span></span>
            {etfAt !== null && <span className="basis-full font-normal tracking-normal sm:basis-auto">报价截至 {quoteClock(etfAt)}</span>}
          </p>
          {etfs.length ? (
            <ul className="divide-y divide-line-soft">
              {etfs.map((q) => {
                const flow = data?.etfs?.find((e) => e.symbol === q.symbol);
                return (
                  <li key={q.symbol} className="py-2 first:pt-0 last:pb-0">
                    <p className="flex items-baseline justify-between gap-3">
                      <span className="text-[13px] text-ink-2">{q.name}{behind(q, etfAt) && clock(q)}</span>
                      <span className="flex items-baseline gap-2 tabular-nums">
                        <span className="text-[15px] font-semibold text-ink">{q.price.toFixed(q.digits)}</span>
                        <span className={`text-[12.5px] ${tone(q.changePercent)}`}>{pct(q.changePercent)}</span>
                      </span>
                    </p>
                    <p className="mt-0.5 flex items-baseline justify-between gap-3 text-[12px]">
                      <span className="text-ink-4">{flow ? `份额 ${flow.shares.toFixed(2)} 亿份（${monthDay(flow.day)} 快照）` : "份额快照每日 07:00 生成"}</span>
                      {flow && <span className={`tabular-nums ${tone(flow.changePercent)}`}>{flow.changePercent !== null ? "较上期" : ""} {pct(flow.changePercent)}</span>}
                    </p>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="py-2 text-[13px] text-ink-4">黄金ETF报价在 A 股交易时段采集。</p>
          )}
        </div>
      </div>

      <div className="mt-4 border-t border-line-soft pt-3">
        <p className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="text-[12px] font-medium tracking-[0.08em] text-ink-4">黄金股 <span className="font-normal tracking-normal">等权均值</span></span>
          {stockAt !== null && <span className="order-last basis-full text-[12px] text-ink-4 sm:order-none sm:basis-auto">报价截至 {quoteClock(stockAt)}</span>}
          {average !== null && <span className={`text-[13px] font-medium tabular-nums ${tone(average)}`}>{pct(average)}（{moves.length} 只）</span>}
        </p>
        {stocks.length ? (
          // Phones: one name per row; wider screens: three columns.
          <ul className="grid grid-cols-1 gap-x-6 sm:grid-cols-3">
            {stocks.map((q) => (
              <li key={q.symbol} className="flex items-baseline justify-between gap-2 border-b border-line-soft py-1.5">
                <span className="min-w-0 truncate text-[13px] text-ink-2">{q.name}{q.delayed && <span className="ml-1 text-[11px] text-ink-4">延迟</span>}{behind(q, stockAt) && clock(q)}</span>
                <span className="flex shrink-0 items-baseline gap-1.5 tabular-nums">
                  <span className="text-[14px] font-semibold text-ink">{q.price.toFixed(q.digits)}</span>
                  <span className={`w-[54px] text-right text-[12px] ${tone(q.changePercent)}`}>{pct(q.changePercent)}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-ink-4">黄金股报价在 A 股与港股交易时段采集。</p>
        )}
      </div>
      <p className="mt-3 text-[12px] leading-relaxed text-ink-4">
        ETF 份额为每个交易日 07:00（北京时间）的快照，较上期即较上一份快照；黄金股均值为所列个股涨跌幅的等权平均，未按市值加权。仅供参考，不构成投资建议。
      </p>
    </section>
  );
}
