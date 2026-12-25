-- The user audit reads link_evidence (realtimeRiskEligibility and realtimeRiskUnit), but a change of it did not change dashboard_revision, so it did not
-- queue the record, did not reach the dashboard index and left no change-log row: a pre-aggregation built from the record kept the old value.
-- Same function as 0039 with one more condition; every condition of 0039 stays. Side effect: an update that only changes link_evidence queues the
-- record once more, and the projection it gets is the same as before.
CREATE OR REPLACE FUNCTION business_archive.bump_audit_dashboard_revision()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.raw IS DISTINCT FROM OLD.raw OR NEW.labels IS DISTINCT FROM OLD.labels
       OR NEW.scan_result IS DISTINCT FROM OLD.scan_result OR NEW.risk_level IS DISTINCT FROM OLD.risk_level
       OR NEW.reconciled_to IS DISTINCT FROM OLD.reconciled_to
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.account_id IS DISTINCT FROM OLD.account_id
       OR NEW.card_id IS DISTINCT FROM OLD.card_id OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
       OR NEW.content IS DISTINCT FROM OLD.content
       OR NEW.link_evidence IS DISTINCT FROM OLD.link_evidence THEN
        NEW.dashboard_revision := OLD.dashboard_revision+1;
    END IF;
    RETURN NEW;
END
$$;
