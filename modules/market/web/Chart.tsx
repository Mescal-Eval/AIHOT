// The /market page's price chart: XAU/USD over a selectable range (今日 1m · 五日 5m · 一年 1d),
// client-fetched and redrawn as a monotone curve, like the engine's heat charts. Crosshair via a
// title attribute per point is deliberately absent; the chart answers "which direction, how fast",
// not point reading.
import { useEffect, useMemo, useState } from "react";
import { curvePath, areaPath, type Pt } from "@aihot/web/features/hot/curve";

const RANGES = [
  { key: "1d", label: "今日", interval: "1m", points: 360 },
  { key: "5d", label: "五日", interval: "5m", points: 360 },
  { key: "1y", label: "一年", interval: "1d", points: 360 },
] as const;

interface Candle {
  ts: string;
  close: number;
}

function path(values: number[], width: number, height: number): string {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts: Pt[] = values.map((v, i) => [(i / Math.max(values.length - 1, 1)) * width, height - ((v - min) / span) * (height - 8) - 4]);
  return curvePath(pts);
}

function area(values: number[], width: number, height: number): string {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts: Pt[] = values.map((v, i) => [(i / Math.max(values.length - 1, 1)) * width, height - ((v - min) / span) * (height - 8) - 4]);
  return areaPath(pts, height);
}

export function Chart({ symbol }: { symbol: string }) {
  const [range, setRange] = useState<(typeof RANGES)[number]["key"]>("1d");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [state, setState] = useState<"loading" | "ok" | "empty">("loading");
  const def = RANGES.find((r) => r.key === range)!;
  useEffect(() => {
    let alive = true;
    setState("loading");
    fetch(`/api/v1/market/candles?symbol=${symbol}&interval=${def.interval}&limit=${def.points}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { candles?: Candle[] } | null) => {
        if (!alive) return;
        const list = json?.candles ?? [];
        setCandles(list);
        setState(list.length > 1 ? "ok" : "empty");
      })
      .catch(() => { if (alive) setState("empty"); });
    return () => { alive = false; };
  }, [symbol, def.interval, def.points]);
  const values = useMemo(() => candles.map((c) => c.close), [candles]);
  const first = values[0];
  const last = values.at(-1);
  const up = first !== undefined && last !== undefined && last >= first;
  return (
    <div className="card p-4">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="text-[15px] font-semibold text-ink">伦敦金现走势</h2>
        <div className="flex gap-1" role="tablist" aria-label="区间">
          {RANGES.map((r) => (
            <button
              key={r.key}
              role="tab"
              aria-selected={r.key === range}
              onClick={() => setRange(r.key)}
              className={`min-h-7 rounded-full px-3 text-[13px] transition-colors ${r.key === range ? "bg-accent-soft font-medium text-accent" : "text-ink-3 hover:bg-well"}`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
      {state === "ok" ? (
        <>
          <svg viewBox="0 0 320 120" className="h-32 w-full" preserveAspectRatio="none" aria-hidden="true">
            <path d={area(values, 320, 120)} className="fill-accent-soft" />
            <path d={path(values, 320, 120)} fill="none" className={`stroke-current ${up ? "text-up" : "text-down"}`} strokeWidth="1.6" />
          </svg>
          <p className={`mt-2 text-[13px] tabular-nums ${up ? "text-up" : "text-down"}`}>
            区间 {((last! - first!) / first! * 100).toFixed(2)}%
            <span className="ml-2 text-ink-4">{candles.length} 个数据点</span>
          </p>
        </>
      ) : (
        <p className="py-10 text-center text-[13px] text-ink-4">{state === "loading" ? "读取中…" : "暂无该区间的 K 线数据"}</p>
      )}
    </div>
  );
}
