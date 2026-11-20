CREATE TABLE account_contact_phones (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  phone text NOT NULL CHECK (phone ~ '^[+]?[0-9]{7,15}$')
);
