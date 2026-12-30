-- Batch 4 (B2): every attempt to send a verification mail is kept: when, what the provider answered, and for which purpose.
-- The key is the keyed digest of the address used by the challenge tables, so no address is stored here.
CREATE TABLE IF NOT EXISTS email_delivery_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email_key text NOT NULL, purpose text NOT NULL CHECK(purpose IN ('register','reset')),
  generation text NOT NULL, issued_at timestamptz NOT NULL, attempted_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL CHECK(state IN ('accepted','failed')), provider_request_id text, provider_error text
);
CREATE INDEX IF NOT EXISTS email_delivery_attempts_email ON email_delivery_attempts(email_key, id DESC);
