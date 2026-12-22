-- Retention deletes run with SET LOCAL xyuno.retention = 'on' and must not subtract from the hourly rollup.
-- Function body is the 0029 definition; the only change is the skip check at the start.
CREATE OR REPLACE FUNCTION business_archive.moderation_metric_rollup()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    r business_archive.moderation_metric_facts;
    step integer;
BEGIN
    IF current_setting('xyuno.retention', true) = 'on' THEN RETURN NULL; END IF;
    FOR step IN SELECT unnest(CASE TG_OP WHEN 'INSERT' THEN ARRAY[1] WHEN 'DELETE' THEN ARRAY[-1] ELSE ARRAY[-1,1] END)
    LOOP
        IF step=1 THEN r := NEW; ELSE r := OLD; END IF;
        INSERT INTO business_archive.moderation_metric_hourly AS h
          (hour,scope,records,called,timeouts,rate_limited,supplier_unknown,unlinked)
        VALUES (date_bin('1 hour',r.occurred_at,'2000-01-01+08'::timestamptz),
          jsonb_build_object('tenant_id',r.tenant_id,'source',r.source,'scene',r.scene,'channel',r.channel,
            'model_id',r.model_id,'model_version',r.model_version,'policy_ref',r.policy_ref,
            'policy_version',r.policy_version,'role_card_version',r.role_card_version),
          step,step*(r.called IS TRUE)::integer,step*coalesce(r.failure='moderation_timeout',false)::integer,
          step*coalesce(r.failure='moderation_rate_limited',false)::integer,
          step*(r.called IS NULL)::integer,step*(r.tenant_id IS NULL OR r.account_id IS NULL)::integer)
        ON CONFLICT(hour,scope) DO UPDATE SET records=h.records+EXCLUDED.records,called=h.called+EXCLUDED.called,
          timeouts=h.timeouts+EXCLUDED.timeouts,rate_limited=h.rate_limited+EXCLUDED.rate_limited,
          supplier_unknown=h.supplier_unknown+EXCLUDED.supplier_unknown,unlinked=h.unlinked+EXCLUDED.unlinked;
    END LOOP;
    RETURN NULL;
END
$$;
