CREATE TABLE market_candles (
  symbol text NOT NULL,
  bar text NOT NULL,
  ts timestamptz NOT NULL,
  open numeric(14,4) NOT NULL,
  high numeric(14,4) NOT NULL,
  low numeric(14,4) NOT NULL,
  close numeric(14,4) NOT NULL,
  volume numeric(18,2),
  source_name text NOT NULL,
  PRIMARY KEY (symbol, bar, ts)
)
