-- Historical unaffiliated traffic stays local; it must never acquire a managed identity.
UPDATE business_archive.ingest_checkpoints SET client_node='local' WHERE client_node IS NULL;
ALTER TABLE business_archive.ingest_checkpoints ALTER COLUMN client_node SET NOT NULL;
ALTER TABLE business_archive.ingest_checkpoints DROP CONSTRAINT ingest_checkpoints_pkey;
ALTER TABLE business_archive.ingest_checkpoints ADD PRIMARY KEY(client_node,stream);
