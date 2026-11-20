-- Explicit bridge for the verified isolated local copy only; never auto-run.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS chat_options jsonb NOT NULL DEFAULT '{}';
