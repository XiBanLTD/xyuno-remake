CREATE TABLE email_sk_rotations (
    account_id text NOT NULL REFERENCES accounts(id),
    operation_id uuid NOT NULL,
    old_key_id text NOT NULL,
    completed_at timestamptz,
    PRIMARY KEY(account_id, operation_id)
);
CREATE UNIQUE INDEX email_sk_rotation_pending ON email_sk_rotations(account_id) WHERE completed_at IS NULL;
