ALTER TABLE briefing_runs
  DROP CONSTRAINT briefing_runs_outcome_check,
  ADD CONSTRAINT briefing_runs_outcome_check CHECK (outcome IN (
    'no_keywords',
    'no_new_content',
    'preferences_unavailable',
    'service_unavailable',
    'search_failed',
    'source_check_failed',
    'publish_failed',
    'published',
    'unchanged'
  )),
  ADD COLUMN published_edition_date date GENERATED ALWAYS AS (
    CASE WHEN outcome IN ('published', 'unchanged') THEN target_edition_date END
  ) STORED,
  ADD CONSTRAINT briefing_runs_published_edition_fkey
    FOREIGN KEY (published_edition_date) REFERENCES briefing_editions (edition_date);

CREATE INDEX briefing_runs_published_edition_idx
  ON briefing_runs (published_edition_date)
  WHERE published_edition_date IS NOT NULL;
