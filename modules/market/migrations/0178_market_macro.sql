CREATE TABLE market_macro (
  series text NOT NULL,
  day date NOT NULL,
  value numeric(16,4) NOT NULL,
  source_name text NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series, day)
)
