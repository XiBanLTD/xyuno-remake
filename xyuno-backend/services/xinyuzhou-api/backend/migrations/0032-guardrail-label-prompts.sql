-- Batch 6 (C3, H6): input guardrail prompts. When the detection of the player's own input passes but names labels, the prompt the operator wrote
-- for each label is added to the turn's system prompt. One configuration at a time; every save is a new revision and the rows are never changed.
CREATE TABLE guardrail_label_prompts (
  revision integer PRIMARY KEY CHECK(revision > 0),
  general_prompt text NOT NULL DEFAULT '' CHECK(length(general_prompt) <= 400),
  prompts jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(prompts)='object'),
  intercept jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(intercept)='object'),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION guardrail_label_prompts_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'guardrail_label_prompts is append-only'; END $$;
CREATE TRIGGER guardrail_label_prompts_append_only BEFORE UPDATE OR DELETE ON guardrail_label_prompts
  FOR EACH ROW EXECUTE FUNCTION guardrail_label_prompts_append_only();
