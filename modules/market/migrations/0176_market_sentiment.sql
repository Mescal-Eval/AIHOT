CREATE TABLE market_sentiment (
  article_id text PRIMARY KEY,
  direction text NOT NULL,
  confidence numeric(4,3) NOT NULL,
  horizon text NOT NULL,
  drivers jsonb NOT NULL DEFAULT '[]',
  model text NOT NULL,
  classified_at timestamptz NOT NULL DEFAULT now()
)
