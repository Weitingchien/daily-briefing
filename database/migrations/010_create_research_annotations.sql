CREATE TABLE research_annotations (
  edition_date date NOT NULL REFERENCES briefing_editions (edition_date) ON DELETE CASCADE,
  research_id text NOT NULL CHECK (btrim(research_id) <> ''),
  notes text NOT NULL DEFAULT '',
  highlights jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(highlights) = 'array'),
  page_notes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(page_notes) = 'array'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (edition_date, research_id)
);
