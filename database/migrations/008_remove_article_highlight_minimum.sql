ALTER TABLE briefing_editions
  ADD COLUMN has_removed_articles boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT briefing_editions_highlights_check,
  ADD CONSTRAINT briefing_editions_highlights_check CHECK (
    CASE WHEN jsonb_typeof(highlights) = 'array' THEN
      jsonb_array_length(highlights) <= 3 AND
      (has_removed_articles OR jsonb_array_length(highlights) >= 1)
    ELSE false END
  );
