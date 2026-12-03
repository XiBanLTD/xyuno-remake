CREATE TABLE content_provenance_supplements (
 id text PRIMARY KEY,
 history_id text NOT NULL UNIQUE,
 tenant_id text NOT NULL,
 account_id text NOT NULL,
 job_id text NOT NULL,
 step_name text NOT NULL,
 original_content_hash text NOT NULL,
 original_task_created_at timestamptz NOT NULL,
 metadata jsonb NOT NULL CHECK (jsonb_typeof(metadata)='object'
   AND metadata ?& ARRAY['Label','ContentProducer','ProduceID','ReservedCode1','ContentPropagator','PropagateID','ReservedCode2']
   AND metadata->>'Label'='1' AND metadata->>'ProduceID'=id),
 producer_name text NOT NULL,
 algorithm_name text NOT NULL,
 model text NOT NULL,
 supplemented_at timestamptz NOT NULL DEFAULT now(),
 supplemented_by text NOT NULL,
 source text NOT NULL,
 basis text NOT NULL,
 UNIQUE(job_id,step_name)
);
CREATE INDEX content_provenance_supplements_tenant ON content_provenance_supplements(tenant_id,history_id);
