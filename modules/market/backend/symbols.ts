// The symbols the module follows and where each quote comes from, best source first.
// Sources: "paid" (goldapi/metalsdev, XAU spot only), "sina" (hq.sinajs.cn, GBK), "east" (eastmoney push2).
// Every code was probed against the live endpoints before being written here; the parsers
// (providers/*) are the only place that knows each source's field layout.
export interface SymbolDef {
  key: string;
  name: string;
  unit: string;
  digits: number;
  /** gold: the metal itself; driver: macro drivers; domestic: CNY-denominated. */
  role: "gold" | "driver" | "domestic";
  /** Round-number step for key levels, in the symbol's own units (null: none). */
  roundStep: number | null;
  sinaCodes?: string[];
  eastSecid?: string;
}

export const SYMBOLS: ReadonlyArray<SymbolDef> = [
  { key: "XAUUSD", name: "伦敦金现", unit: "美元/盎司", digits: 2, role: "gold", roundStep: 50, sinaCodes: ["hf_XAU"], eastSecid: "122.XAU" },
  { key: "GC", name: "COMEX 期金", unit: "美元/盎司", digits: 2, role: "gold", roundStep: 50, sinaCodes: ["hf_GC"], eastSecid: "101.GC00Y" },
  { key: "AU0", name: "沪金主连", unit: "元/克", digits: 2, role: "domestic", roundStep: 10, eastSecid: "113.aum" },
  { key: "AU9999", name: "黄金9999", unit: "元/克", digits: 2, role: "domestic", roundStep: 10, eastSecid: "118.AU9999" },
  { key: "DXY", name: "美元指数", unit: "", digits: 4, role: "driver", roundStep: 1, sinaCodes: ["DINIW"], eastSecid: "100.UDI" },
  { key: "US10Y", name: "美债10年收益率", unit: "%", digits: 4, role: "driver", roundStep: null, eastSecid: "171.US10Y" },
  { key: "USDCNY", name: "美元/人民币", unit: "", digits: 4, role: "driver", roundStep: null, sinaCodes: ["fx_susdcny"] },
];

export const GOLD_SYMBOLS = ["XAUUSD", "GC"] as const;

export const CANDLE_SYMBOLS = SYMBOLS.filter((s) => s.eastSecid).map((s) => s.key);

export function symbolDef(key: string): SymbolDef | null {
  return SYMBOLS.find((s) => s.key === key) ?? null;
}

export const CANDLE_BARS = ["1m", "5m", "1d"] as const;
export type CandleBar = (typeof CANDLE_BARS)[number];

/** eastmoney klt: 1 minute, 5 minutes, one day. */
export const BAR_KLT: Record<CandleBar, number> = { "1m": 1, "5m": 5, "1d": 101 };

/** How long each bar kind is kept (retention), in days. */
export const BAR_RETENTION_DAYS: Record<CandleBar, number> = { "1m": 7, "5m": 90, "1d": Infinity };
