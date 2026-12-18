// The /market price chart: candlesticks with a volume sub-panel, a right-hand price axis, MA5/10/20
// overlays and a snapping crosshair, drawn as plain SVG in the measured container width (no chart
// library, no viewBox distortion). Conventions follow the mainstream Chinese market software: red
// is up, green is down, the last price sits on a dashed line with an axis tag, and hovering a
// candle shows its OHLC in the info strip instead of a floating tooltip.
import { useEffect, useMemo, useRef, useState } from "react";
import { beijingDate, beijingTime } from "@aihot/contracts/time";

// The offered granularities, mainstream order: 1m 5m 15m 60m 4h daily weekly. Each carries its own
// bar count (how far the window reaches), served by the module's aggregated read layer. The page
// owns the choice: the tape strip and the signal table mark the frame the chart is on.
const RANGES = [
  { key: "1m", label: "1分", points: 240 },
  { key: "5m", label: "5分", points: 300 },
  { key: "15m", label: "15分", points: 400 },
  { key: "60m", label: "60分", points: 300 },
  { key: "4h", label: "4小时", points: 260 },
  { key: "1d", label: "日线", points: 320 },
  { key: "1w", label: "周线", points: 150 },
] as const;

export type ChartRange = (typeof RANGES)[number]["key"];
/** Whether a frame key, as the market API names it, is one the chart can show. */
export const isChartRange = (key: string): key is ChartRange => RANGES.some((r) => r.key === key);

interface Candle {
  ts: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

const H = 372;
const PRICE_H = 252;
const VOL_TOP = 268;
const VOL_H = 78;
const TIME_H = 24;
const AXIS_W = 64;
/** Extra bars fetched before the visible window so the moving averages are warm at its left edge. */
const MA_WARMUP = 30;
const MA_PERIODS = [5, 10, 20] as const;
const MA_COLORS = ["#e2b454", "#8fb0e8", "#c79be8"];

/** A finite integer inside [min, max]; NaN and Infinity fall back to `fallback`. */
function clampInt(value: number, min: number, max: number, fallback: number = min): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** A "nice" grid step for a value span, in the chart's own units. */
function niceStep(span: number): number {
  const raw = span / 5;
  const pow = 10 ** Math.floor(Math.log10(raw || 1));
  return ([1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw) || 1;
}

/** Simple moving average of the last n closes ending at each index (null until warm). */
function maSeries(closes: number[], n: number): Array<number | null> {
  const out: Array<number | null> = [];
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i]!;
    if (i >= n) sum -= closes[i - n]!;
    out.push(i >= n - 1 ? sum / n : null);
  }
  return out;
}

// Labels read in Beijing time (the API stamps bars in UTC ISO); daily and weekly bars name their
// Beijing day, intraday bars the wall-clock minute, midnight names the day.
function labelFor(ts: string, interval: string): string {
  const day = beijingDate(ts).slice(5).replace("-", "/");
  const time = beijingTime(ts);
  return interval === "1d" || interval === "1w" ? day : time === "00:00" ? day : time;
}

export function Chart({ symbol, digits = 2, range, onRangeChange }: { symbol: string; digits?: number; range: ChartRange; onRangeChange: (range: ChartRange) => void }) {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [state, setState] = useState<"loading" | "ok" | "empty">("loading");
  const box = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<{ index: number; y: number } | null>(null);
  // The visible window over the fetched bars: how many bars, and how far its right edge sits from
  // the newest bar. Wheel zooms `count` around the bar under the cursor; dragging pans `offset`.
  const [count, setCount] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const drag = useRef<{ x: number; offset: number; slot: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const def = RANGES.find((r) => r.key === range)!;
  useEffect(() => {
    let alive = true;
    setState("loading");
    // A new interval starts at its newest bars, fitted to the width.
    setCount(null);
    setOffset(0);
    fetch(`/api/v1/market/candles?symbol=${symbol}&interval=${def.key}&limit=${def.points + MA_WARMUP}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { candles?: Candle[] } | null) => {
        if (!alive) return;
        const list = json?.candles ?? [];
        setCandles(list);
        setState(list.length > 5 ? "ok" : "empty");
      })
      .catch(() => { if (alive) setState("empty"); });
    return () => { alive = false; };
  }, [symbol, def.key, def.points]);

  const view = useMemo(() => {
    if (state !== "ok" || width < 160) return null;
    const plotW = width - AXIS_W;
    const fit = Math.max(30, Math.floor(plotW / 3.5));
    // Every window number is forced into a finite integer inside the data: a NaN (a drag whose
    // slot went stale after a zoom) would otherwise slice to nothing and crash the page.
    const shown = clampInt(count ?? fit, 10, Math.max(10, candles.length - MA_WARMUP));
    const start = clampInt(candles.length - shown - offset, 0, candles.length - shown);
    const bars = candles.slice(start, start + shown).map((c, i) => ({ ...c, i }));
    if (!bars.length) return null;
    const closes = candles.map((c) => c.close);
    const mas = MA_PERIODS.map((n) => maSeries(closes, n).slice(start, start + shown));
    // The volume panel is drawn only when the symbol reports volume (spot gold does not); otherwise
    // the price panel takes the whole height.
    const volMax = Math.max(...bars.map((b) => b.volume ?? 0), 0);
    const hasVolume = volMax > 0;
    const priceH = hasVolume ? PRICE_H : VOL_TOP + VOL_H;
    const volTop = hasVolume ? VOL_TOP : null;
    const highs = bars.map((b) => b.high);
    const lows = bars.map((b) => b.low);
    let lo = Math.min(...lows);
    let hi = Math.max(...highs);
    for (const series of mas) for (const v of series) if (v !== null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = (hi - lo) * 0.05 || hi * 0.01 || 1;
    lo -= pad; hi += pad;
    const priceY = (p: number) => priceH - ((p - lo) / (hi - lo)) * priceH;
    const priceAt = (y: number) => lo + (1 - y / priceH) * (hi - lo);
    const slot = plotW / bars.length;
    const cx = (i: number) => i * slot + slot / 2;
    const grid: number[] = [];
    for (let p = Math.ceil(lo / niceStep(hi - lo)) * niceStep(hi - lo); p < hi; p += niceStep(hi - lo)) grid.push(p);
    const tickEvery = Math.max(1, Math.ceil(bars.length / 6));
    const ticks = bars.filter((b) => b.i % tickEvery === 0);
    const last = bars.at(-1)!;
    const newest = offset === 0;
    return { bars, mas, plotW, priceY, priceAt, priceH, slot, cx, volMax, volTop, grid, ticks, last, newest, shown, start };
  }, [candles, state, width, count, offset]);

  // The hovered bar, kept inside the current window: a zoom can shrink the window under the pointer.
  const hoverBar = hover && view ? view.bars[clampInt(hover.index, 0, view.bars.length - 1)] : undefined;
  const shown = hoverBar ?? view?.last;
  const fmt = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toFixed(digits));
  const changePct = shown ? ((shown.close - shown.open) / shown.open) * 100 : null;

  /** Zoom around the bar under the pointer so it stays under the pointer: zooming out adds bars on both sides. */
  const zoom = (factor: number, anchorX: number) => {
    if (!view || !Number.isFinite(factor) || !Number.isFinite(anchorX)) return;
    const { shown: before, start } = view;
    const after = clampInt(before * factor, 10, candles.length);
    if (after === before) return;
    const anchorFrac = Math.min(1, Math.max(0, anchorX / view.plotW));
    // The bar `anchorFrac` of the way across the window keeps its place in the new window.
    const anchorBar = start + anchorFrac * (before - 1);
    const newStart = Math.round(anchorBar - anchorFrac * (after - 1));
    const clampedStart = Math.min(Math.max(0, newStart), candles.length - after);
    setCount(after);
    setOffset(candles.length - after - clampedStart);
  };

  // The wheel is handled by a native non-passive listener (React's onWheel is passive, so it cannot
  // stop the page from scrolling under the chart). Registered once the chart is drawn; it reads the
  // latest zoom closure through a ref so it never goes stale.
  const svg = useRef<SVGSVGElement | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomRef.current(e.deltaY > 0 ? 1.15 : 1 / 1.15, e.clientX - rect.left);
    };
    el.addEventListener("wheel", onWheelNative, { passive: false });
    return () => el.removeEventListener("wheel", onWheelNative);
  }, [state === "ok"]);

  return (
    <div className="card p-4">
      {/* The seven ranges do not fit beside the title on a phone: the list then wraps onto its own line. */}
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
        <h2 className="shrink-0 whitespace-nowrap text-[15px] font-semibold text-ink">伦敦金现走势</h2>
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="区间">
          {RANGES.map((r) => (
            <button
              key={r.key}
              role="tab"
              aria-selected={r.key === range}
              onClick={() => onRangeChange(r.key)}
              className={`min-h-7 whitespace-nowrap rounded-full px-3 text-[13px] transition-colors ${r.key === range ? "bg-accent-soft font-medium text-accent" : "text-ink-3 hover:bg-well"}`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
      <div ref={box} className="select-none">
        {state === "ok" && view && shown ? (
          <>
            {/* Info strip: the hovered candle's OHLC, or the latest one; MA legend beside it. */}
            <div className="mb-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[12px] tabular-nums">
              <span className="text-ink-4">{labelFor(shown.ts, def.key)}</span>
              <span className="text-ink-3">开 <b className={shown.close >= shown.open ? "font-semibold text-up" : "font-semibold text-down"}>{fmt(shown.open)}</b></span>
              <span className="text-ink-3">高 <b className="text-ink">{fmt(shown.high)}</b></span>
              <span className="text-ink-3">低 <b className="text-ink">{fmt(shown.low)}</b></span>
              <span className="text-ink-3">收 <b className={shown.close >= shown.open ? "font-semibold text-up" : "font-semibold text-down"}>{fmt(shown.close)}</b></span>
              {changePct !== null && <span className={changePct >= 0 ? "text-up" : "text-down"}>{changePct >= 0 ? "+" : ""}{changePct.toFixed(2)}%</span>}
              <span className="text-ink-3">量 <b className="text-ink">{shown.volume === null ? "—" : Math.round(shown.volume).toLocaleString("en-US")}</b></span>
              {view.mas.map((series, k) => {
                const v = series.at(-1);
                return <span key={k} style={{ color: MA_COLORS[k]! }}>MA{MA_PERIODS[k]} {v === null || v === undefined ? "—" : v.toFixed(digits)}</span>;
              })}
              <span className="ml-auto hidden text-ink-4 sm:inline">滚轮缩放 · 拖拽平移 · 双击复位</span>
            </div>
            <svg
              ref={svg}
              width={width}
              height={H}
              className={`block touch-none ${dragging ? "cursor-grabbing" : "cursor-crosshair"}`}
              aria-label={`伦敦金现${def.label}K线，最新 ${view.last.close.toFixed(digits)}`}
              onDoubleClick={() => { setCount(null); setOffset(0); }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { x: e.clientX, offset, slot: 0, moved: false };
              }}
              onPointerMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const x = e.clientX - rect.left;
                setHover({ index: clampInt(Math.floor(x / view.slot), 0, view.bars.length - 1), y: clampInt(e.clientY - rect.top, 0, view.priceH) });
                const d = drag.current;
                if (!d) return;
                if (!d.moved && Math.abs(e.clientX - d.x) < 4) return;
                d.moved = true;
                setDragging(true);
                // Dragging right brings older bars in: one bar per slot of travel, measured in the
                // current slot (a zoom mid-drag changes it) and kept inside the data.
                const bars = view.slot > 0 ? Math.round((e.clientX - d.x) / view.slot) : 0;
                setOffset(clampInt(d.offset + bars, 0, candles.length - view.shown));
              }}
              onPointerUp={(e) => {
                if (!drag.current?.moved) setHover(null);
                drag.current = null;
                setDragging(false);
                if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
              }}
              onPointerLeave={() => { if (!drag.current) setHover(null); }}
            >
              {/* Price grid and the right-hand axis labels. */}
              {view.grid.map((p) => (
                <g key={p}>
                  <line x1={0} x2={view.plotW} y1={view.priceY(p)} y2={view.priceY(p)} className="stroke-line-soft" strokeWidth={1} shapeRendering="crispEdges" />
                  <text x={view.plotW + 6} y={view.priceY(p) + 3.5} className="fill-ink-4" fontSize={10}>{p.toFixed(digits)}</text>
                </g>
              ))}
              {/* Candles: wick then body, grouped by direction. */}
              {view.bars.map((b) => {
                const up = b.close >= b.open;
                const color = up ? "var(--up)" : "var(--down)";
                const yO = view.priceY(b.open);
                const yC = view.priceY(b.close);
                const top = Math.min(yO, yC);
                const bodyH = Math.max(Math.abs(yC - yO), 1);
                const bodyW = Math.max(1, Math.floor(view.slot * 0.62));
                return (
                  <g key={b.i} stroke={color} fill={color}>
                    <line x1={view.cx(b.i)} x2={view.cx(b.i)} y1={view.priceY(b.high)} y2={view.priceY(b.low)} strokeWidth={1} />
                    <rect x={view.cx(b.i) - bodyW / 2} y={top} width={bodyW} height={bodyH} />
                  </g>
                );
              })}
              {/* Moving averages. */}
              {view.mas.map((series, k) => {
                let path = "";
                series.forEach((v, i) => { if (v !== null) path += `${path ? "L" : "M"}${view.cx(i).toFixed(1)} ${view.priceY(v).toFixed(1)}`; });
                return <path key={k} d={path} fill="none" stroke={MA_COLORS[k]!} strokeWidth={1.2} />;
              })}
              {/* Newest price: dashed line across the plot with an axis tag, only while the newest bar is in view. */}
              {view.newest && (() => {
                const y = view.priceY(view.last.close);
                const up = view.last.close >= view.last.open;
                return (
                  <g>
                    <line x1={0} x2={view.plotW} y1={y} y2={y} stroke={up ? "var(--up)" : "var(--down)"} strokeWidth={1} strokeDasharray="3 3" opacity={0.7} />
                    <rect x={view.plotW + 1} y={y - 8} width={AXIS_W - 4} height={16} rx={2} fill={up ? "var(--up)" : "var(--down)"} />
                    <text x={view.plotW + 5} y={y + 3.5} fontSize={10} fill="var(--accent-contrast)">{view.last.close.toFixed(digits)}</text>
                  </g>
                );
              })()}
              {/* Volume sub-panel, only when the symbol reports volume. */}
              {view.volTop !== null && <g>
                {view.bars.map((b) => {
                  const v = b.volume ?? 0;
                  if (v <= 0) return null;
                  const h = Math.max(1, (v / view.volMax) * VOL_H);
                  return <rect key={b.i} x={view.cx(b.i) - Math.max(1, Math.floor(view.slot * 0.62)) / 2} y={VOL_TOP + VOL_H - h} width={Math.max(1, Math.floor(view.slot * 0.62))} height={h} fill={b.close >= b.open ? "var(--up)" : "var(--down)"} opacity={0.75} />;
                })}
                <line x1={0} x2={view.plotW} y1={VOL_TOP + VOL_H} y2={VOL_TOP + VOL_H} className="stroke-line" strokeWidth={1} shapeRendering="crispEdges" />
                <text x={view.plotW + 6} y={view.volTop + 10} className="fill-ink-4" fontSize={10}>{Math.round(view.volMax).toLocaleString("en-US")}</text>
              </g>}
              {/* Crosshair, snapped to the hovered candle; the axis tag follows the pointer. */}
              {hover && (() => {
                const x = view.cx(hoverBar!.i);
                return (
                  <g pointerEvents="none">
                    <line x1={x} x2={x} y1={0} y2={view.volTop !== null ? view.volTop + VOL_H : view.priceH} className="stroke-ink-3" strokeWidth={1} strokeDasharray="2 3" />
                    {hover.y <= view.priceH && (
                      <g>
                        <line x1={0} x2={view.plotW} y1={hover.y} y2={hover.y} className="stroke-ink-3" strokeWidth={1} strokeDasharray="2 3" />
                        <rect x={view.plotW + 1} y={hover.y - 8} width={AXIS_W - 4} height={16} rx={2} className="fill-ink-3" />
                        <text x={view.plotW + 5} y={hover.y + 3.5} fontSize={10} fill="var(--accent-contrast)">{view.priceAt(hover.y).toFixed(digits)}</text>
                      </g>
                    )}
                  </g>
                );
              })()}
              {/* Time axis. */}
              {view.ticks.map((b) => (
                <text key={b.i} x={Math.min(view.cx(b.i), view.plotW - 4)} y={H - 7} fontSize={10} textAnchor="middle" className="fill-ink-4">{labelFor(b.ts, def.key)}</text>
              ))}
            </svg>
          </>
        ) : (
          <p className="py-16 text-center text-[13px] text-ink-4">{state === "loading" ? "读取中…" : "暂无该区间的 K 线数据"}</p>
        )}
      </div>
    </div>
  );
}
