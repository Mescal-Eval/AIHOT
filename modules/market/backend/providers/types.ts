// One snapshot of one symbol, whatever source produced it. Times are instants; prices are numbers
// in the symbol's own unit (providers scale eastmoney's fixed-point values).
export interface Quote {
  symbol: string;
  price: number;
  open: number | null;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  quoteAt: Date;
  sourceName: string;
}

export interface Candle {
  symbol: string;
  bar: string;
  ts: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  sourceName: string;
}
