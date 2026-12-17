-- The day's tape history: every minute reading appended, so the page can draw which stretches of the
-- day were calm, heightened or jumping. market_tape itself keeps only the latest reading per symbol;
-- this log is the record the tape timeline and the short-term statistics read.
CREATE TABLE IF NOT EXISTS market_tape_log (
  symbol text NOT NULL,
  ts timestamptz NOT NULL,
  state text NOT NULL,
  move30 numeric NOT NULL,
  z30 numeric NOT NULL,
  rvol numeric,
  move60 numeric,
  jump_direction text,
  PRIMARY KEY (symbol, ts)
);
