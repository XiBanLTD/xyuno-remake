-- Transactional byte projections. Existing payloads are filled by the explicit,
-- resumable statistics-backfill command. Installation does not rewrite source tables.
CREATE TABLE content_measurements (
    category text NOT NULL, entity_id text NOT NULL, owner_id text NOT NULL,
    structured_bytes bigint NOT NULL, dimension text NOT NULL,
    PRIMARY KEY(category,entity_id)
);
CREATE INDEX content_measurements_owner ON content_measurements(owner_id,category);
CREATE TABLE content_measurement_backfills (
    category text PRIMARY KEY, source_key text NOT NULL, after_id text, ready boolean NOT NULL
);
DO $migration$
DECLARE
    s record;
    key_field text;
    source_owner text;
    source_bytes text;
    measured_dimension text;
    updated_columns text;
    source_has_rows boolean;
BEGIN
    IF current_setting('server_encoding') <> 'UTF8' THEN
        RAISE EXCEPTION 'UTF8 database encoding required for content measurement version 1';
    END IF;
    FOR s IN SELECT * FROM (VALUES
        ('personal_works','id','account_id','name,content','kind'),
        ('shared_works','id','account_id','name,content','kind'),
        ('product_reviews','id','account_id','snapshot','status'),
        ('conversations','id','account_id','title,work_snapshot,persona_snapshot,player_defaults,appearance,chat_options','kind'),
        ('messages','id','conversation_id','content,state_snapshot','role'),
        ('message_candidates','id','conversation_id','content,state_snapshot',''),
        ('conversation_memories','id','conversation_id','text,origin',''),
        ('conversation_summaries','conversation_id','conversation_id','text',''),
        ('conversation_states','conversation_id','conversation_id','data',''),
        ('conversation_saves','id','conversation_id','name,snapshot',''),
        ('conversation_shares','id','account_id','title,messages',''),
        ('account_profiles','id','account_id','category,fact','status')
    ) AS source(category, key_col, owner_col, fields, dimension_col) LOOP
        key_field := format('x.%I',s.key_col);
        source_owner := format('x.%I',s.owner_col);
        SELECT string_agg(format('octet_length(x.%I::text)::bigint',f),' + ')
          INTO source_bytes FROM unnest(string_to_array(s.fields,',')) AS fields(f);
        measured_dimension := CASE WHEN s.category='messages' THEN
            'x.role || ''/'' || CASE WHEN x.active THEN ''active'' ELSE ''inactive'' END'
            WHEN s.category='shared_works' THEN 'x.kind || ''/'' || x.visibility || ''/'' || x.moderation_status'
            WHEN s.dimension_col='' THEN '''''' ELSE format('x.%I',s.dimension_col) END;
        EXECUTE format('CREATE FUNCTION measure_content(x %I) RETURNS content_measurements
            LANGUAGE sql STABLE SET search_path FROM CURRENT AS %L', s.category,
            format('SELECT %L::text,%s,%s,%s,%s',s.category,key_field,source_owner,source_bytes,measured_dimension));
        EXECUTE format('CREATE FUNCTION %I() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS %L',
            'sync_statistics_'||s.category, format($trigger$
                BEGIN
                    IF TG_OP='DELETE' THEN
                        DELETE FROM content_measurements WHERE category=%L AND entity_id=OLD.%I;
                        RETURN OLD;
                    END IF;
                    IF TG_OP='UPDATE' AND OLD.%I IS DISTINCT FROM NEW.%I THEN
                        DELETE FROM content_measurements WHERE category=%L AND entity_id=OLD.%I;
                    END IF;
                    INSERT INTO content_measurements SELECT m.* FROM measure_content(NEW) AS m
                    ON CONFLICT(category,entity_id) DO UPDATE SET
                        owner_id=excluded.owner_id,structured_bytes=excluded.structured_bytes,dimension=excluded.dimension;
                    RETURN NEW;
                END
            $trigger$,s.category,s.key_col,s.key_col,s.key_col,s.category,s.key_col));
        SELECT string_agg(DISTINCT quote_ident(f),',') INTO updated_columns
        FROM unnest(string_to_array(concat_ws(',',s.fields,s.key_col,s.owner_col,NULLIF(s.dimension_col,''),
            CASE s.category WHEN 'messages' THEN 'active' WHEN 'shared_works' THEN 'visibility,moderation_status' END),',')) AS cols(f);
        EXECUTE format('CREATE TRIGGER content_statistics_sync AFTER INSERT OR UPDATE OF %s OR DELETE ON %I
            FOR EACH ROW EXECUTE FUNCTION %I()', updated_columns,s.category,'sync_statistics_'||s.category);
        EXECUTE format('SELECT EXISTS(SELECT FROM %I)',s.category) INTO source_has_rows;
        INSERT INTO content_measurement_backfills VALUES(s.category,s.key_col,NULL,NOT source_has_rows);
    END LOOP;
END
$migration$;

CREATE FUNCTION backfill_content_measurements(batch_size integer)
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
        ON CONFLICT(category,entity_id) DO NOTHING
    ) SELECT count(*)::integer,max((x).%I) FROM batch', source.category,source.source_key,source.source_key,source.source_key)
       INTO scanned,last_id USING source.after_id,batch_size;
    complete := scanned<batch_size;
    UPDATE content_measurement_backfills SET after_id=COALESCE(last_id,after_id),ready=complete WHERE category=source.category;
    measured_category := source.category;
    RETURN NEXT;
END
$$;
