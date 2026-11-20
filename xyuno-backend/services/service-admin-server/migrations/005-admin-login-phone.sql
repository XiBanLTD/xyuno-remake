-- Older contact numbers were saved for correspondence only. Keep those historical
-- values intact and require an explicit profile save to enable a number for login.
ALTER TABLE platform.admin_login_profiles ADD COLUMN phone text UNIQUE
  CHECK (phone ~ '^[+]861[3-9][0-9]{9}$');
