-- 'abandoned' ends the pipeline on purpose: the provider's safety filter declined the article's
-- content and would decline every retry too (Zhipu 1301 and friends). It is not "failed" — the
-- stuck-content alert counts that one, and the admin's bulk re-queue would only pay to be refused
-- again. NOT VALID: rows written before are all five old states and satisfy the wider check.
ALTER TABLE articles ADD CONSTRAINT articles_processing_state_check
  CHECK (processing_state IN ('new', 'analyzed', 'skipped', 'failed', 'blocked', 'abandoned')) NOT VALID;
