-- How each classic signal has fared on each time frame (backend/setups.ts): after the signal, did
-- the price close on the signal's side within the frame's horizon, against the same reading on any
-- bar. Recomputed nightly off the longest series stored; `samples` is what the rates are worth.
CREATE TABLE market_setup_stats (
  symbol text NOT NULL,
  frame text NOT NULL,
  setup text NOT NULL,
  direction text NOT NULL,
  samples integer NOT NULL,
  hit numeric(6,2) NOT NULL,
  base numeric(6,2) NOT NULL,
  leg numeric(6,2),
  leg_base numeric(6,2),
  pre numeric(6,2),
  horizon_bars integer NOT NULL,
  source_label text NOT NULL,
  first_ts timestamptz NOT NULL,
  last_ts timestamptz NOT NULL,
  bars integer NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, frame, setup)
)
