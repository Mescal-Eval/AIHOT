-- A research series kept apart from the candles: COMEX gold futures' hourly bars, imported once
-- from Yahoo Finance (backend/research.ts), because the free K-line source's intraday history
-- reaches back days. Stamped where each bar closed, like the site's own intraday rows.
CREATE TABLE market_research_bars (
  source text NOT NULL,
  symbol text NOT NULL,
  frame text NOT NULL,
  ts timestamptz NOT NULL,
  open numeric(14,4) NOT NULL,
  high numeric(14,4) NOT NULL,
  low numeric(14,4) NOT NULL,
  close numeric(14,4) NOT NULL,
  volume numeric(18,2),
  PRIMARY KEY (source, symbol, frame, ts)
)
