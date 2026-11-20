ALTER TABLE email_accounts ALTER COLUMN credential DROP NOT NULL, ALTER COLUMN allocation_subject DROP NOT NULL;
ALTER TABLE email_accounts ADD CONSTRAINT email_allocation_pair CHECK ((credential IS NULL) = (allocation_subject IS NULL));
