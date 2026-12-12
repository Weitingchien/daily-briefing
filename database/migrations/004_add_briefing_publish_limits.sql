ALTER TABLE briefing_preferences
  ADD COLUMN research_publish_limit smallint NOT NULL DEFAULT 10,
  ADD COLUMN news_publish_limit smallint NOT NULL DEFAULT 10,
  ADD CONSTRAINT briefing_preferences_research_publish_limit_check
    CHECK (research_publish_limit BETWEEN 0 AND 10),
  ADD CONSTRAINT briefing_preferences_news_publish_limit_check
    CHECK (news_publish_limit BETWEEN 0 AND 10),
  ADD CONSTRAINT briefing_preferences_publish_limits_not_empty_check
    CHECK (research_publish_limit > 0 OR news_publish_limit > 0);
