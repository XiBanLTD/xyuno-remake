ALTER TABLE business_archive.security_audit_settings
 ADD COLUMN schedule_mode text NOT NULL DEFAULT 'interval' CHECK (schedule_mode IN ('interval','daily')),
 ADD COLUMN daily_time text NOT NULL DEFAULT '02:00' CHECK (daily_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
