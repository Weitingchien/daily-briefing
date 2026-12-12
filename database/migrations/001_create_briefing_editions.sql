CREATE TABLE briefing_editions (
  edition_date date PRIMARY KEY
    CONSTRAINT briefing_editions_date_check
    CHECK (
      edition_date >= DATE '0001-01-01'
      AND edition_date <= DATE '9999-12-31'
    ),
  status text NOT NULL
    CONSTRAINT briefing_editions_status_check
    CHECK (status IN ('draft', 'published')),
  title text NOT NULL
    CONSTRAINT briefing_editions_title_check
    CHECK (btrim(title) <> ''),
  intro text NOT NULL
    CONSTRAINT briefing_editions_intro_check
    CHECK (btrim(intro) <> ''),
  highlights jsonb NOT NULL
    CONSTRAINT briefing_editions_highlights_check
    CHECK (
      CASE
        WHEN jsonb_typeof(highlights) = 'array'
          THEN jsonb_array_length(highlights) = 3
        ELSE false
      END
    ),
  research jsonb NOT NULL
    CONSTRAINT briefing_editions_research_check
    CHECK (jsonb_typeof(research) = 'array'),
  news jsonb NOT NULL
    CONSTRAINT briefing_editions_news_check
    CHECK (jsonb_typeof(news) = 'array')
);

COMMENT ON COLUMN briefing_editions.edition_date IS
  'Calendar date in Asia/Taipei, exposed as YYYY-MM-DD.';

CREATE INDEX briefing_editions_latest_published_idx
  ON briefing_editions (edition_date DESC)
  WHERE status = 'published';
