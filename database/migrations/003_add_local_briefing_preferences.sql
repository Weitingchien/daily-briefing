CREATE TABLE briefing_preferences (
  singleton_id smallint
    CONSTRAINT briefing_preferences_pkey PRIMARY KEY
    DEFAULT 1,
  schedule_timezone text NOT NULL
    CONSTRAINT briefing_preferences_schedule_timezone_text_check
    CHECK (
      schedule_timezone = btrim(schedule_timezone)
      AND char_length(schedule_timezone) BETWEEN 1 AND 100
    ),
  expected_run_time time(0) without time zone NOT NULL,
  CONSTRAINT briefing_preferences_singleton_check
    CHECK (singleton_id = 1),
  CONSTRAINT briefing_preferences_expected_run_time_check
    CHECK (
      expected_run_time >= TIME '00:00'
      AND expected_run_time < TIME '24:00'
      AND extract(second FROM expected_run_time) = 0
    )
);

CREATE FUNCTION briefing_validate_schedule_timezone()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_timezone_names
    WHERE name = NEW.schedule_timezone
  ) THEN
    RAISE EXCEPTION 'Unknown schedule timezone.'
      USING
        ERRCODE = '23514',
        CONSTRAINT = 'briefing_preferences_schedule_timezone_check';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER briefing_preferences_validate_schedule_timezone
BEFORE INSERT OR UPDATE OF schedule_timezone
ON briefing_preferences
FOR EACH ROW
EXECUTE FUNCTION briefing_validate_schedule_timezone();

CREATE TABLE briefing_preference_keywords (
  singleton_id smallint NOT NULL
    REFERENCES briefing_preferences (singleton_id)
    ON DELETE CASCADE,
  position smallint NOT NULL
    CONSTRAINT briefing_preference_keywords_position_check
    CHECK (position BETWEEN 1 AND 20),
  keyword text NOT NULL
    CONSTRAINT briefing_preference_keywords_keyword_check
    CHECK (
      keyword = btrim(keyword)
      AND char_length(keyword) BETWEEN 1 AND 80
    ),
  normalized_keyword text NOT NULL
    CONSTRAINT briefing_preference_keywords_normalized_check
    CHECK (
      normalized_keyword = btrim(normalized_keyword)
      AND char_length(normalized_keyword) >= 1
    ),
  CONSTRAINT briefing_preference_keywords_pkey
    PRIMARY KEY (singleton_id, position),
  CONSTRAINT briefing_preference_keywords_normalized_key
    UNIQUE (singleton_id, normalized_keyword)
);

INSERT INTO briefing_preferences (
  singleton_id,
  schedule_timezone,
  expected_run_time
) VALUES (
  1,
  'Asia/Taipei',
  TIME '08:00'
);
