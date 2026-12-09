-- Articles the provider's content filter refuses are given up on instead of retried: a new terminal
-- state arrives in 0184. The check is replaced, not dropped for good (0124/0125, 0149/0150).
ALTER TABLE articles DROP CONSTRAINT IF EXISTS articles_processing_state_check;
