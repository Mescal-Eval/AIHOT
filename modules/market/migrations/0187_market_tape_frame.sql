-- The tape read on the longer time frames (backend/frames.ts): one row per symbol and frame, the
-- latest reading only, as market_tape is for the half hour. The frames are shown side by side and
-- are never announced: only the half hour's jumps are news.
CREATE TABLE market_tape_frame (
  symbol text NOT NULL,
  frame text NOT NULL,
  state text NOT NULL,
  move numeric(8,4) NOT NULL,
  z numeric(9,2) NOT NULL,
  rvol numeric(7,2),
  jump_at timestamptz,
  jump_direction text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, frame)
)
