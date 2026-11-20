ALTER TABLE registration_invites
    ADD COLUMN policy_tenant_id text,
    ADD COLUMN share_text text NOT NULL DEFAULT '欢迎参加内测 🎉';
