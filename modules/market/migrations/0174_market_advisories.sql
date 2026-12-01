CREATE TABLE market_advisories (
  id bigserial PRIMARY KEY,
  symbol text NOT NULL,
  rule text NOT NULL,
  direction text NOT NULL,
  strength int NOT NULL,
  price numeric(14,4) NOT NULL,
  level numeric(14,4),
  title text NOT NULL,
  body text NOT NULL,
  comment text,
  payload jsonb NOT NULL DEFAULT '{}',
  dedupe_key text NOT NULL UNIQUE,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
)
