-- Batch 2 (B3): one timed credit can pay several invitations, or part of one. Payouts are what has been paid per
-- beneficiary, invited account and stage; the remaining amount of a stage is its due amount minus these rows.
CREATE TABLE IF NOT EXISTS product_invite_payouts (
  beneficiary text NOT NULL REFERENCES accounts(id),
  invited text NOT NULL REFERENCES product_invites(account_id),
  stage text NOT NULL CHECK(stage IN ('registration','bind','conversation')),
  operation_id text NOT NULL, amount bigint NOT NULL CHECK(amount>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(beneficiary,invited,stage,operation_id)
);
