ALTER TABLE briefing_runs
  ADD COLUMN current_stage text NOT NULL DEFAULT 'starting' CHECK (current_stage IN (
    'starting',
    'loading_preferences',
    'checking_service',
    'collecting_candidates',
    'checking_sources',
    'publishing'
  )),
  ADD COLUMN stage_updated_at timestamptz,
  ADD CONSTRAINT briefing_runs_stage_updated_at_check CHECK (
    stage_updated_at IS NULL OR stage_updated_at >= started_at
  );

UPDATE briefing_runs
SET current_stage = CASE outcome
  WHEN 'no_keywords' THEN 'loading_preferences'
  WHEN 'preferences_unavailable' THEN 'loading_preferences'
  WHEN 'service_unavailable' THEN 'checking_service'
  WHEN 'no_new_content' THEN 'collecting_candidates'
  WHEN 'search_failed' THEN 'collecting_candidates'
  WHEN 'source_check_failed' THEN 'checking_sources'
  WHEN 'publish_failed' THEN 'publishing'
  WHEN 'published' THEN 'publishing'
  WHEN 'unchanged' THEN 'publishing'
  ELSE 'starting'
END
WHERE outcome IS NOT NULL;
