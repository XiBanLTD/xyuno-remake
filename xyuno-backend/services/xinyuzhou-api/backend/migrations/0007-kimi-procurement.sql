ALTER TABLE procurement_accounts
  DROP CONSTRAINT procurement_accounts_vendor_check,
  ADD CONSTRAINT procurement_accounts_vendor_check
    CHECK (vendor IN ('qwen', 'deepseek', 'lingxin', 'kimi'));
