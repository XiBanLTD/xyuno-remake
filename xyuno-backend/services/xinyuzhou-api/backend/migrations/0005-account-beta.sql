CREATE TABLE account_management (
    account_id text PRIMARY KEY REFERENCES accounts(id),
    is_beta boolean NOT NULL DEFAULT false,
    created_by_admin boolean NOT NULL DEFAULT false
);
