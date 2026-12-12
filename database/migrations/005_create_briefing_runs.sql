CREATE TABLE briefing_runs (
  run_id uuid PRIMARY KEY,
  target_edition_date date NOT NULL CHECK (
    target_edition_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
  ),
  trigger_type text NOT NULL CHECK (trigger_type IN ('scheduled', 'manual')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  outcome text CHECK (outcome IN (
    'no_keywords',
    'no_new_content',
    'preferences_unavailable',
    'service_unavailable',
    'search_failed',
    'source_check_failed',
    'publish_failed'
  )),
  CHECK ((finished_at IS NULL) = (outcome IS NULL)),
  CHECK (finished_at >= started_at)
);

CREATE INDEX briefing_runs_recent_idx ON briefing_runs (started_at DESC, run_id DESC);
