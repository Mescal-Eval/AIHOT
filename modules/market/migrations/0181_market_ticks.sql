-- London spot's minute prices, kept for the tape reading (backend/tape.ts): the last half hour is
-- read from them, not from the K-lines, so it does not depend on the K-line source being up.
CREATE TABLE market_ticks (
  symbol text NOT NULL,
  ts timestamptz NOT NULL,
  price numeric(14,4) NOT NULL,
  PRIMARY KEY (symbol, ts)
)
