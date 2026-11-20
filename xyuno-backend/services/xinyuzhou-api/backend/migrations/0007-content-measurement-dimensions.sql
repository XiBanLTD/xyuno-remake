-- Extend the existing projections. Backfill holds source-row locks until commit
-- and can safely refresh a projection created with the earlier dimension rules.
CREATE OR REPLACE FUNCTION measure_content(x conversation_memories) RETURNS content_measurements
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT 'conversation_memories'::text,x.id,x.conversation_id,
        octet_length(x.text)::bigint + octet_length(x.origin::text)::bigint,
        CASE WHEN x.enabled THEN 'enabled' ELSE 'disabled' END
$$;
CREATE OR REPLACE FUNCTION measure_content(x conversation_states) RETURNS content_measurements
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT 'conversation_states'::text,x.conversation_id,x.conversation_id,octet_length(x.data::text)::bigint,
        CASE WHEN x.invalidated THEN 'invalidated' ELSE 'valid' END
$$;
CREATE OR REPLACE FUNCTION measure_content(x conversation_shares) RETURNS content_measurements
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT 'conversation_shares'::text,x.id,x.account_id,
        octet_length(x.title)::bigint + octet_length(x.messages::text)::bigint,
        CASE WHEN x.active THEN 'active' ELSE 'inactive' END
$$;

DROP TRIGGER content_statistics_sync ON conversation_memories;
CREATE TRIGGER content_statistics_sync AFTER INSERT OR DELETE OR UPDATE OF conversation_id,enabled,id,origin,text
    ON conversation_memories FOR EACH ROW EXECUTE FUNCTION sync_statistics_conversation_memories();
DROP TRIGGER content_statistics_sync ON conversation_states;
CREATE TRIGGER content_statistics_sync AFTER INSERT OR DELETE OR UPDATE OF conversation_id,data,invalidated
    ON conversation_states FOR EACH ROW EXECUTE FUNCTION sync_statistics_conversation_states();
DROP TRIGGER content_statistics_sync ON conversation_shares;
CREATE TRIGGER content_statistics_sync AFTER INSERT OR DELETE OR UPDATE OF account_id,active,id,messages,title
    ON conversation_shares FOR EACH ROW EXECUTE FUNCTION sync_statistics_conversation_shares();

UPDATE content_measurement_backfills SET after_id=NULL,ready=CASE category
    WHEN 'conversation_memories' THEN NOT EXISTS (SELECT FROM conversation_memories)
    WHEN 'conversation_states' THEN NOT EXISTS (SELECT FROM conversation_states)
    WHEN 'conversation_shares' THEN NOT EXISTS (SELECT FROM conversation_shares)
    END WHERE category IN ('conversation_memories','conversation_states','conversation_shares');

CREATE OR REPLACE FUNCTION backfill_content_measurements(batch_size integer)
RETURNS TABLE(measured_category text, scanned integer, complete boolean)
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    source content_measurement_backfills;
    last_id text;
BEGIN
    IF batch_size IS NULL OR batch_size NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'Invalid statistics batch size'; END IF;
    SELECT * INTO source FROM content_measurement_backfills WHERE NOT ready ORDER BY category LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    EXECUTE format('WITH batch AS MATERIALIZED (
        SELECT x FROM %I x WHERE ($1 IS NULL OR x.%I > $1)
        ORDER BY x.%I LIMIT $2 FOR UPDATE OF x
    ), stored AS (
        INSERT INTO content_measurements SELECT m.* FROM batch b CROSS JOIN LATERAL measure_content(b.x) m
        ON CONFLICT(category,entity_id) DO UPDATE SET
            owner_id=excluded.owner_id,structured_bytes=excluded.structured_bytes,dimension=excluded.dimension
        WHERE (content_measurements.owner_id,content_measurements.structured_bytes,content_measurements.dimension)
            IS DISTINCT FROM (excluded.owner_id,excluded.structured_bytes,excluded.dimension)
    ) SELECT count(*)::integer,max((x).%I) FROM batch', source.category,source.source_key,source.source_key,source.source_key)
       INTO scanned,last_id USING source.after_id,batch_size;
    complete := scanned<batch_size;
    UPDATE content_measurement_backfills SET after_id=COALESCE(last_id,after_id),ready=complete WHERE category=source.category;
    measured_category := source.category;
    RETURN NEXT;
END
$$;
