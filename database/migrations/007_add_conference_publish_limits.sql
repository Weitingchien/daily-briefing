CREATE FUNCTION briefing_valid_conference_limits(limits jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT CASE
    WHEN jsonb_typeof(limits) = 'object' THEN NOT EXISTS (
      SELECT 1
      FROM jsonb_each(limits) AS entry(venue, daily_limit)
      WHERE entry.venue NOT IN (
        'NeurIPS', 'ICML', 'ICLR', 'ACL', 'EMNLP', 'NAACL', 'KDD', 'SIGIR', 'WWW', 'AAAI'
      ) OR entry.daily_limit::text !~ '^([1-9]|10)$'
    )
    ELSE false
  END;
$$;

ALTER TABLE briefing_preferences
  DROP CONSTRAINT briefing_preferences_publish_limits_not_empty_check,
  ADD COLUMN conference_publish_limits jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT briefing_preferences_conference_publish_limits_check
    CHECK (briefing_valid_conference_limits(conference_publish_limits)),
  ADD CONSTRAINT briefing_preferences_publish_limits_not_empty_check
    CHECK (
      research_publish_limit > 0 OR news_publish_limit > 0 OR conference_publish_limits <> '{}'::jsonb
    );

CREATE OR REPLACE FUNCTION briefing_refresh_source_claims()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'published' THEN
    WITH candidates AS (
      SELECT
        'research'::text AS item_kind,
        value ->> 'id' AS item_id,
        briefing_normalize_source_url(source.url) AS normalized_url,
        briefing_extract_arxiv_id(source.url) AS arxiv_id
      FROM jsonb_array_elements(NEW.research)
      CROSS JOIN LATERAL (
        SELECT value ->> 'url' AS url
        UNION ALL
        SELECT value -> 'conference' ->> 'arxivUrl'
        WHERE briefing_extract_arxiv_id(value -> 'conference' ->> 'arxivUrl') IS NOT NULL
          AND briefing_extract_arxiv_id(value -> 'conference' ->> 'arxivUrl')
            IS DISTINCT FROM briefing_extract_arxiv_id(value ->> 'url')
      ) AS source
      UNION ALL
      SELECT
        'news'::text AS item_kind,
        value ->> 'id' AS item_id,
        briefing_normalize_source_url(value ->> 'url') AS normalized_url,
        NULL::text AS arxiv_id
      FROM jsonb_array_elements(NEW.news)
    )
    INSERT INTO briefing_source_claims (edition_date, item_kind, item_id, normalized_url, arxiv_id)
    SELECT NEW.edition_date, candidate.item_kind, candidate.item_id, candidate.normalized_url, candidate.arxiv_id
    FROM candidates AS candidate
    WHERE NOT EXISTS (
      SELECT 1
      FROM briefing_source_claims AS existing
      WHERE existing.edition_date = NEW.edition_date
        AND (existing.normalized_url = candidate.normalized_url OR existing.arxiv_id = candidate.arxiv_id)
    )
    ORDER BY candidate.normalized_url COLLATE "C";
  END IF;

  RETURN NEW;
END;
$$;
