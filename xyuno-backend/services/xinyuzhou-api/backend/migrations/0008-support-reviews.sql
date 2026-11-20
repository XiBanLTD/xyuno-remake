CREATE INDEX product_approved_publication_review ON product_reviews(publication_id,decided_at)
    WHERE status='approved';

ALTER TABLE product_tickets ADD COLUMN review_attempt_id text;

-- A submission has immutable evidence. Each event keeps the conversation as it
-- stood when that event committed, so out-of-order deliveries can be replayed.
CREATE FUNCTION archive_support_review(ticket_id_in text, decision text DEFAULT NULL, new_round boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    ticket product_tickets%ROWTYPE;
    tenant text;
    seq bigint;
    attempt text;
    material jsonb;
BEGIN
    IF NOT (SELECT enabled FROM case_archive_settings WHERE singleton) THEN RETURN NULL; END IF;
    SELECT * INTO STRICT ticket FROM product_tickets WHERE id=ticket_id_in FOR UPDATE;
    IF ticket.review_attempt_id IS NULL AND ticket.status='closed' THEN RETURN NULL; END IF;
    SELECT tenant_id INTO STRICT tenant FROM accounts WHERE id=ticket.account_id;
    seq := nextval(pg_get_serial_sequence('case_archive_outbox','version'));
    attempt := CASE WHEN ticket.review_attempt_id IS NULL THEN ticket.id
                    WHEN new_round THEN ticket.id || ':' || seq::text ELSE ticket.review_attempt_id END;
    material := jsonb_build_object('subject',ticket.subject,'ticket_status',ticket.status,'messages',
        coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.id,'author_role',m.author_role,'text',m.text,
            'attachments',m.attachments,'created_at',m.created_at) ORDER BY m.created_at,m.id)
            FROM product_ticket_messages m WHERE m.ticket_id=ticket.id),'[]'::jsonb));
    IF ticket.review_attempt_id IS DISTINCT FROM attempt THEN
        UPDATE product_tickets SET review_attempt_id=attempt WHERE id=ticket.id;
        INSERT INTO case_archive_submissions(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence)
        VALUES('support',ticket.id,attempt,tenant,ticket.account_id,CASE WHEN new_round THEN now() ELSE ticket.created_at END,material);
    END IF;
    INSERT INTO case_archive_outbox(version,domain,case_id,attempt_id,operation,status,outcome)
    VALUES(seq,'support',ticket.id,attempt,nullif(current_setting('xyuno.case_operation',true),''),
        coalesce(decision,CASE WHEN ticket.status='closed' THEN 'closed' ELSE 'pending' END),material);
    RETURN attempt;
END $$;
