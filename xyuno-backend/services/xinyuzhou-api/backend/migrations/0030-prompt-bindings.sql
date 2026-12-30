-- Batch 6 (C10, H9): a purpose (role template, memory templates, the compact Lingxin template, the Agent template, the support template)
-- is bound to the text of one published prompt version. The text is stored here, so a task freezes it and later changes never touch
-- tasks already queued. `tenant_id` is '' for a binding that applies to every tenant; a tenant binding overrides it.
CREATE TABLE prompt_bindings (
  purpose text NOT NULL CHECK(purpose IN ('role','memory_short','memory_long','lingxin_lite','agent','support')),
  tenant_id text NOT NULL DEFAULT '',
  prompt_id text NOT NULL CHECK(length(prompt_id) BETWEEN 1 AND 100),
  version integer NOT NULL CHECK(version > 0),
  checksum text NOT NULL CHECK(checksum ~ '^[a-f0-9]{64}$'),
  content text NOT NULL CHECK(length(content) BETWEEN 1 AND 100000),
  revision integer NOT NULL DEFAULT 1 CHECK(revision > 0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(purpose, tenant_id)
);
-- Every bind and unbind, newest last. Appended only.
CREATE TABLE prompt_binding_history (
  id bigserial PRIMARY KEY,
  purpose text NOT NULL,
  tenant_id text NOT NULL,
  action text NOT NULL CHECK(action IN ('bind','unbind')),
  prompt_id text NOT NULL,
  version integer NOT NULL,
  checksum text NOT NULL,
  revision integer NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX prompt_binding_history_scope ON prompt_binding_history(purpose, tenant_id, id DESC);
CREATE FUNCTION prompt_binding_history_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'prompt_binding_history is append-only'; END $$;
CREATE TRIGGER prompt_binding_history_append_only BEFORE UPDATE OR DELETE ON prompt_binding_history
  FOR EACH ROW EXECUTE FUNCTION prompt_binding_history_append_only();
