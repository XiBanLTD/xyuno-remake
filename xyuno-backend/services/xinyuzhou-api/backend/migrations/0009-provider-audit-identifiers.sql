-- Provider identifiers are evidence only; never replace local idempotency keys.
ALTER TABLE provider_executions ADD COLUMN supplier_request_id text;
ALTER TABLE provider_executions ADD COLUMN supplier_response_id text;
CREATE INDEX provider_executions_supplier_request ON provider_executions(supplier_request_id)
  WHERE supplier_request_id IS NOT NULL;
