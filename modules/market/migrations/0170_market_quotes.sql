CREATE TABLE market_quotes (
  symbol text PRIMARY KEY,
  price numeric(14,4) NOT NULL,
  open numeric(14,4),
  high numeric(14,4),
  low numeric(14,4),
  previous_close numeric(14,4),
  change_percent numeric(10,4),
  quote_at timestamptz NOT NULL,
  source_name text NOT NULL,
  delayed boolean NOT NULL DEFAULT false,
  fetched_at timestamptz NOT NULL DEFAULT now()
)
