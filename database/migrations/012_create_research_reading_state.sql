CREATE TABLE research_reading_state (
  edition_date date NOT NULL REFERENCES briefing_editions (edition_date) ON DELETE CASCADE,
  research_id text NOT NULL CHECK (btrim(research_id) <> ''),
  is_favorite boolean NOT NULL DEFAULT false,
  favorited_at timestamptz NULL,
  last_opened_at timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (edition_date, research_id),
  CHECK (is_favorite OR favorited_at IS NULL)
);

CREATE INDEX research_reading_state_favorites_idx
  ON research_reading_state (favorited_at DESC)
  WHERE is_favorite = true;

CREATE INDEX research_reading_state_recent_idx
  ON research_reading_state (last_opened_at DESC)
  WHERE last_opened_at IS NOT NULL;
