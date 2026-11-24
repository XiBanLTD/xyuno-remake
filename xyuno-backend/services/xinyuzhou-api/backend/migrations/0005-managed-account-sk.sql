CREATE TABLE admin_account_sk_operations (
    account_id text NOT NULL REFERENCES accounts(id), operation_id uuid NOT NULL,
    actor_id text NOT NULL, action text NOT NULL CHECK (action IN ('issue','reset')),
    tenant_id text NOT NULL, app_id text NOT NULL, device_id text, key_id text, subject text,
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','completed','rejected')),
    created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
    PRIMARY KEY(account_id,operation_id)
);
CREATE UNIQUE INDEX admin_account_sk_pending ON admin_account_sk_operations(account_id) WHERE state='pending';
