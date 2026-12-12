CREATE TABLE research_qa_sessions (
  edition_date date NOT NULL REFERENCES briefing_editions (edition_date) ON DELETE CASCADE,
  research_id text NOT NULL CHECK (btrim(research_id) <> ''),
  conversation_id text NULL CHECK (conversation_id IS NULL OR btrim(conversation_id) <> ''),
  indexed_pages integer NOT NULL DEFAULT 0 CHECK (indexed_pages >= 0),
  indexed_lines integer NOT NULL DEFAULT 0 CHECK (indexed_lines >= 0),
  skipped_references boolean NOT NULL DEFAULT false,
  messages jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(messages) = 'array'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (edition_date, research_id)
);
