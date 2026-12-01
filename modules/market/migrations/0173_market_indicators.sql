CREATE TABLE market_indicators (
  symbol text NOT NULL,
  day date NOT NULL,
  metrics jsonb NOT NULL,
  levels jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, day)
)
