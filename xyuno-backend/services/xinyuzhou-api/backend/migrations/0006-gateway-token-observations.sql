-- Gateway and supplier own settlement. The business service keeps the counters
-- actually returned by its gateway, independently of pricing and settlement.
CREATE TABLE gateway_token_observations (
    account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    request_id text NOT NULL,
    usage jsonb NOT NULL,
    -- Replay evidence is used solely for consistency checks.
    reported_fields jsonb NOT NULL,
    conflicting boolean NOT NULL DEFAULT false,
    PRIMARY KEY(account_id, request_id)
);
