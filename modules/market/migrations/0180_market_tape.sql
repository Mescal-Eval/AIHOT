-- The minute tape reading of one symbol: what gold is doing right now (backend/tape.ts).
CREATE TABLE market_tape (
  symbol text PRIMARY KEY,
  state text NOT NULL,
  move30 numeric(8,4) NOT NULL,
  move60 numeric(8,4),
  z30 numeric(9,2) NOT NULL,
  rvol numeric(7,2),
  jump_at timestamptz,
  jump_direction text,
  updated_at timestamptz NOT NULL DEFAULT now()
)
