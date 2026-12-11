-- A research series the source cannot supply: the tape symbol's 5-minute bars aggregated from the
-- site's own minute quotes (market_ticks), which are kept for 30 days. The free K-line source only
-- reaches about a week back, so a downtime gap would otherwise be lost for good. No volume column:
-- spot gold has no central volume, and the research reads moves, not turnover.
CREATE TABLE IF NOT EXISTS market_bar5m (
  symbol text NOT NULL,
  ts timestamptz NOT NULL,
  open numeric NOT NULL,
  high numeric NOT NULL,
  low numeric NOT NULL,
  close numeric NOT NULL,
  ticks integer NOT NULL,
  PRIMARY KEY (symbol, ts)
);
