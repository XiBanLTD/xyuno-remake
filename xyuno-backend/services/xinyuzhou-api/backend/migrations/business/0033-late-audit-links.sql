CREATE TABLE business_archive.late_audit_links (
    record_id text PRIMARY KEY REFERENCES business_archive.security_audit_records(id) ON DELETE CASCADE,
    supplier_account_id text NOT NULL,
    retry_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX late_audit_links_due ON business_archive.late_audit_links(retry_at,record_id);

CREATE FUNCTION business_archive.can_retry_audit_link(r business_archive.security_audit_records)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT coalesce(r.raw->>'source'='provider_history'
      AND r.raw->>'provider'='aliyun_green' AND r.raw->>'provider_region'='cn-shanghai'
      AND r.raw->>'provider_request_id'=r.detection_request_id
      AND r.provider_account_id<>'' AND r.bailian_request_id<>''
      AND r.account_id IS NULL AND r.tenant_id IS NULL AND r.reconciled_to IS NULL
      AND r.raw->>'excluded_test_data' IS DISTINCT FROM 'true',false)
$$;

INSERT INTO business_archive.late_audit_links(record_id,supplier_account_id)
SELECT id,provider_account_id FROM business_archive.security_audit_records r
WHERE business_archive.can_retry_audit_link(r);

CREATE FUNCTION business_archive.queue_late_audit_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF business_archive.can_retry_audit_link(NEW) THEN
        INSERT INTO business_archive.late_audit_links(record_id,supplier_account_id)
        VALUES(NEW.id,NEW.provider_account_id) ON CONFLICT(record_id) DO UPDATE
        SET supplier_account_id=excluded.supplier_account_id
        WHERE late_audit_links.supplier_account_id IS DISTINCT FROM excluded.supplier_account_id;
    ELSE
        DELETE FROM business_archive.late_audit_links WHERE record_id=NEW.id;
    END IF;
    RETURN NULL;
END
$$;
CREATE TRIGGER queue_late_audit_link
AFTER INSERT OR UPDATE OF raw,bailian_request_id,provider_account_id,tenant_id,account_id,reconciled_to
ON business_archive.security_audit_records FOR EACH ROW EXECUTE FUNCTION business_archive.queue_late_audit_link();
