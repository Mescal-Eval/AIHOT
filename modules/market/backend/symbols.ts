// The symbols the module follows and where each quote comes from, best source first.
// Sources: "paid" (goldapi/metalsdev, XAU spot only), "sina" (hq.sinajs.cn, GBK), "east" (eastmoney push2).
// Sina carries everything but the US 10Y and prices the SHFE gold future off the previous settlement
// (the COMEX convention), so it is these symbols' primary source and Eastmoney's; the equities are
// Eastmoney's primary and Sina's fallback. Every code was probed against the live endpoints before
// being written here; the parsers (providers/*) are the only place that knows each source's field layout.
export interface SymbolDef {
  key: string;
  name: string;
  unit: string;
  digits: number;
  /**
   * gold: the monetary metals in dollars (candles, levels, signals); driver: macro drivers;
   * domestic: CNY-denominated; etf / stock: the A-share and Hong Kong gold ETFs and miners, polled
   * on their own slower schedule while those boards trade, with no candles or signals.
   */
  role: "gold" | "driver" | "domestic" | "etf" | "stock";
  /** Round-number step for key levels, in the symbol's own units (null: none). */
  roundStep: number | null;
  /** Sina page codes for the symbols it carries (hq.sinajs.cn; the family prefixes map to the parsers). */
  sinaCodes?: string[];
  eastSecid?: string;
}

export const SYMBOLS: ReadonlyArray<SymbolDef> = [
  { key: "XAUUSD", name: "伦敦金现", unit: "美元/盎司", digits: 2, role: "gold", roundStep: 50, sinaCodes: ["hf_XAU"], eastSecid: "122.XAU" },
  { key: "GC", name: "COMEX 期金", unit: "美元/盎司", digits: 2, role: "gold", roundStep: 50, sinaCodes: ["hf_GC"], eastSecid: "101.GC00Y" },
  { key: "XAGUSD", name: "伦敦银现", unit: "美元/盎司", digits: 2, role: "gold", roundStep: 1, sinaCodes: ["hf_XAG"], eastSecid: "122.XAG" },
  { key: "AU0", name: "沪金主连", unit: "元/克", digits: 2, role: "domestic", roundStep: 10, sinaCodes: ["nf_AU0"], eastSecid: "113.aum" },
  { key: "AU9999", name: "黄金9999", unit: "元/克", digits: 2, role: "domestic", roundStep: 10, sinaCodes: ["gds_AU9999"], eastSecid: "118.AU9999" },
  { key: "DXY", name: "美元指数", unit: "", digits: 4, role: "driver", roundStep: 1, sinaCodes: ["DINIW"], eastSecid: "100.UDI" },
  { key: "US10Y", name: "美债10年收益率", unit: "%", digits: 4, role: "driver", roundStep: null, eastSecid: "171.US10Y" },
  { key: "USDCNY", name: "美元/人民币", unit: "", digits: 4, role: "driver", roundStep: null, sinaCodes: ["fx_susdcny"] },
  // The two largest A-share gold ETFs: their shares outstanding are the domestic flow read.
  { key: "518880", name: "黄金ETF华安", unit: "元", digits: 3, role: "etf", roundStep: null, sinaCodes: ["sh518880"], eastSecid: "1.518880" },
  { key: "159934", name: "黄金ETF易方达", unit: "元", digits: 3, role: "etf", roundStep: null, sinaCodes: ["sz159934"], eastSecid: "0.159934" },
  { key: "600547", name: "山东黄金", unit: "元", digits: 2, role: "stock", roundStep: null, sinaCodes: ["sh600547"], eastSecid: "1.600547" },
  { key: "600489", name: "中金黄金", unit: "元", digits: 2, role: "stock", roundStep: null, sinaCodes: ["sh600489"], eastSecid: "1.600489" },
  { key: "000975", name: "山金国际", unit: "元", digits: 2, role: "stock", roundStep: null, sinaCodes: ["sz000975"], eastSecid: "0.000975" },
  { key: "002155", name: "湖南黄金", unit: "元", digits: 2, role: "stock", roundStep: null, sinaCodes: ["sz002155"], eastSecid: "0.002155" },
  { key: "01818", name: "招金矿业", unit: "港元", digits: 3, role: "stock", roundStep: null, sinaCodes: ["rt_hk01818"], eastSecid: "116.01818" },
  { key: "02899", name: "紫金矿业", unit: "港元", digits: 3, role: "stock", roundStep: null, sinaCodes: ["rt_hk02899"], eastSecid: "116.02899" },
];

export const GOLD_SYMBOLS = ["XAUUSD", "GC"] as const;

/** The symbol the tape reading follows (backend/tape.ts): London spot, the price the site leads with. */
export const TAPE_SYMBOL = "XAUUSD";

/** Gold ETFs and miners: quotes only, on the slower poll. */
export const isEquity = (def: Pick<SymbolDef, "role">) => def.role === "etf" || def.role === "stock";

export const EQUITY_SYMBOLS = SYMBOLS.filter((s) => isEquity(s) && s.eastSecid).map((s) => s.key);

/** Polled every minute with the gold price: everything Eastmoney quotes except the equities. */
export const FAST_SYMBOLS = SYMBOLS.filter((s) => s.eastSecid && !isEquity(s));

/** The minute poll's Sina batch: every non-equity symbol Sina carries (all but the US 10Y). */
export const SINA_FAST = SYMBOLS.filter((s) => !isEquity(s) && s.sinaCodes?.length);

/** ETFs whose shares outstanding are snapshotted each morning (series `etf_shares_<key>` in market_macro). */
export const ETF_SYMBOLS = SYMBOLS.filter((s) => s.role === "etf");

export const CANDLE_SYMBOLS = FAST_SYMBOLS.map((s) => s.key);

export function symbolDef(key: string): SymbolDef | null {
  return SYMBOLS.find((s) => s.key === key) ?? null;
}

export const CANDLE_BARS = ["1m", "5m", "1d"] as const;
export type CandleBar = (typeof CANDLE_BARS)[number];

/** eastmoney klt: 1 minute, 5 minutes, one day. */
export const BAR_KLT: Record<CandleBar, number> = { "1m": 1, "5m": 5, "1d": 101 };

/** How long each bar kind is kept (retention), in days. */
export const BAR_RETENTION_DAYS: Record<CandleBar, number> = { "1m": 7, "5m": 90, "1d": Infinity };
