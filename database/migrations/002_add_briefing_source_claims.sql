CREATE FUNCTION briefing_extract_arxiv_id(source_url text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  matches text[];
  identifier text;
BEGIN
  matches := regexp_match(
    source_url,
    '^https?://(arxiv\.org|www\.arxiv\.org|export\.arxiv\.org)/(abs|pdf|html)/([^?#]+)',
    'i'
  );

  IF matches IS NULL THEN
    RETURN NULL;
  END IF;

  identifier := regexp_replace(matches[3], '\.pdf$', '', 'i');
  identifier := regexp_replace(identifier, 'v[0-9]+$', '', 'i');

  IF identifier !~* '^([0-9]{4}\.[0-9]{4,5}|[a-z][a-z0-9.-]*/[0-9]{7})$' THEN
    RETURN NULL;
  END IF;

  RETURN lower(identifier);
END;
$$;

CREATE FUNCTION briefing_normalize_source_url(source_url text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  arxiv_id text;
  authority text;
  matches text[];
  normalized_path text;
  normalized_query text;
  scheme text;
BEGIN
  arxiv_id := briefing_extract_arxiv_id(source_url);
  IF arxiv_id IS NOT NULL THEN
    RETURN 'https://arxiv.org/abs/' || arxiv_id;
  END IF;

  matches := regexp_match(
    source_url,
    '^([a-z][a-z0-9+.-]*)://([^/?#]+)([^?#]*)(?:\?([^#]*))?(?:#.*)?$',
    'i'
  );

  IF matches IS NULL OR lower(matches[1]) NOT IN ('http', 'https') THEN
    RAISE EXCEPTION 'Source URL must use HTTP or HTTPS.'
      USING ERRCODE = '22023';
  END IF;

  scheme := lower(matches[1]);
  authority := lower(matches[2]);

  IF scheme = 'http' THEN
    authority := regexp_replace(authority, ':80$', '');
  ELSE
    authority := regexp_replace(authority, ':443$', '');
  END IF;

  normalized_path := regexp_replace(coalesce(matches[3], ''), '/+$', '');
  IF normalized_path = '' THEN
    normalized_path := '/';
  END IF;

  SELECT string_agg(parameter, '&' ORDER BY parameter COLLATE "C")
  INTO normalized_query
  FROM unnest(string_to_array(coalesce(matches[4], ''), '&')) AS parameter
  WHERE parameter <> ''
    AND lower(split_part(parameter, '=', 1)) !~ '^utm_'
    AND lower(split_part(parameter, '=', 1)) NOT IN (
      'dclid',
      'fbclid',
      'gclid',
      'mc_cid',
      'mc_eid',
      'msclkid'
    );

  RETURN scheme || '://' || authority || normalized_path
    || CASE
      WHEN normalized_query IS NULL THEN ''
      ELSE '?' || normalized_query
    END;
END;
$$;

ALTER TABLE briefing_editions
  DROP CONSTRAINT briefing_editions_highlights_check;

ALTER TABLE briefing_editions
  ADD CONSTRAINT briefing_editions_highlights_check
  CHECK (
    CASE
      WHEN jsonb_typeof(highlights) = 'array'
        THEN jsonb_array_length(highlights) BETWEEN 1 AND 3
      ELSE false
    END
  );

CREATE TABLE briefing_source_claims (
  claim_id bigint GENERATED ALWAYS AS IDENTITY
    CONSTRAINT briefing_source_claims_pkey PRIMARY KEY,
  edition_date date NOT NULL
    REFERENCES briefing_editions (edition_date)
    ON DELETE RESTRICT,
  item_kind text NOT NULL
    CONSTRAINT briefing_source_claims_kind_check
    CHECK (item_kind IN ('research', 'news')),
  item_id text NOT NULL
    CONSTRAINT briefing_source_claims_item_id_check
    CHECK (btrim(item_id) <> ''),
  normalized_url text NOT NULL,
  arxiv_id text,
  CONSTRAINT briefing_source_claims_normalized_url_key
    UNIQUE (normalized_url)
);

CREATE UNIQUE INDEX briefing_source_claims_arxiv_id_key
  ON briefing_source_claims (arxiv_id)
  WHERE arxiv_id IS NOT NULL;

INSERT INTO briefing_source_claims (
  edition_date,
  item_kind,
  item_id,
  normalized_url,
  arxiv_id
)
SELECT
  edition.edition_date,
  item.item_kind,
  item.value ->> 'id',
  briefing_normalize_source_url(item.value ->> 'url'),
  CASE
    WHEN item.item_kind = 'research'
      THEN briefing_extract_arxiv_id(item.value ->> 'url')
    ELSE NULL
  END
FROM briefing_editions AS edition
CROSS JOIN LATERAL (
  SELECT 'research'::text AS item_kind, value
  FROM jsonb_array_elements(edition.research)
  UNION ALL
  SELECT 'news'::text AS item_kind, value
  FROM jsonb_array_elements(edition.news)
) AS item
WHERE edition.status = 'published';

CREATE FUNCTION briefing_refresh_source_claims()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'published' THEN
    INSERT INTO briefing_source_claims (
      edition_date,
      item_kind,
      item_id,
      normalized_url,
      arxiv_id
    )
    SELECT
      NEW.edition_date,
      item.item_kind,
      item.value ->> 'id',
      briefing_normalize_source_url(item.value ->> 'url'),
      CASE
        WHEN item.item_kind = 'research'
          THEN briefing_extract_arxiv_id(item.value ->> 'url')
        ELSE NULL
      END
    FROM (
      SELECT 'research'::text AS item_kind, value
      FROM jsonb_array_elements(NEW.research)
      UNION ALL
      SELECT 'news'::text AS item_kind, value
      FROM jsonb_array_elements(NEW.news)
    ) AS item
    WHERE NOT EXISTS (
      SELECT 1
      FROM briefing_source_claims AS existing
      WHERE existing.edition_date = NEW.edition_date
        AND (
          existing.normalized_url = briefing_normalize_source_url(item.value ->> 'url')
          OR (
            item.item_kind = 'research'
            AND briefing_extract_arxiv_id(item.value ->> 'url') IS NOT NULL
            AND existing.arxiv_id = briefing_extract_arxiv_id(item.value ->> 'url')
          )
        )
    );
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER briefing_editions_refresh_source_claims
AFTER INSERT OR UPDATE OF status, research, news
ON briefing_editions
FOR EACH ROW
EXECUTE FUNCTION briefing_refresh_source_claims();
