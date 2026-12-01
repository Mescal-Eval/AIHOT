CREATE TABLE market_stance (
  symbol text NOT NULL,
  day date NOT NULL,
  stance text NOT NULL,
  technical numeric(6,3) NOT NULL,
  sentiment numeric(6,3) NOT NULL,
  reasons jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, day)
)
