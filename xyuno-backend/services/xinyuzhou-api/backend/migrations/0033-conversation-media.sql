-- Batch 6 (C7): an image made inside a conversation. A job is registered once per (account, key), run by the worker in phases that are
-- each safe to resume except the one that spends the provider's money (`generating`): a job found in it after a crash is `unknown`
-- and is never submitted again. The result is not shown to anyone when it is made: it is staged privately and sent to generation review
-- (`generation_reviews`, the same chain as every other generated result), and the job shows it only once that review is approved.
CREATE TABLE conversation_media_jobs (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  operation text NOT NULL CHECK(operation IN ('image.generate','image.edit')),
  prompt text NOT NULL CHECK(length(prompt) BETWEEN 1 AND 2000),
  reference_ids text[] NOT NULL DEFAULT '{}' CHECK(cardinality(reference_ids) <= 3),
  model text NOT NULL,
  configuration_id text NOT NULL DEFAULT '',
  phase text NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','generating','saving','submitting','in_review','failed','unknown')),
  -- The player's credential, sealed, so the worker acts as the player and stops when it is revoked (as a task does).
  credential text,
  claim text,
  lease_until timestamptz,
  not_before timestamptz NOT NULL DEFAULT now(),
  -- Where the provider put the finished image; kept so saving can be resumed without asking the provider again.
  result_url text,
  asset_id text,
  review_id text,
  error_code text NOT NULL DEFAULT '',
  error_message text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id, request_key)
);
CREATE INDEX conversation_media_due ON conversation_media_jobs(not_before) WHERE phase IN ('queued','generating','saving','submitting');
CREATE INDEX conversation_media_owner ON conversation_media_jobs(account_id, conversation_id, created_at DESC);
