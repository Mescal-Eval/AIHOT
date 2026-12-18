-- When each stored candle was last written. A daily bar is read as closed only once its row has
-- been written since its session ended: the source lists the new day's row from the morning on, and
-- a row nobody rewrote by the next 07:00 may still be that first snapshot. Rows written before this
-- column existed carry nothing and are read by the clock alone.
ALTER TABLE market_candles ADD COLUMN written_at timestamptz
