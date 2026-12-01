CREATE INDEX CONCURRENTLY IF NOT EXISTS market_advisories_symbol_time_idx ON market_advisories (symbol, occurred_at DESC)
