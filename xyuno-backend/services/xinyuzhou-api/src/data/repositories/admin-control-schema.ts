// Existing DDL, in its original statement order.
export const controlSchema = [
    `CREATE TABLE IF NOT EXISTS capability_policies (
    id text PRIMARY KEY,
    capability_id text NOT NULL,
    scope_key text NOT NULL UNIQUE,
    tenant_id text,
    app_id text,
    configuration_id text,
    state text NOT NULL CHECK(state IN ('enabled','sandbox','deferred','internal')),
    enabled boolean NOT NULL DEFAULT true,
    revision integer NOT NULL DEFAULT 0,
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
    `CREATE INDEX IF NOT EXISTS capability_policies_lookup
    ON capability_policies(capability_id,tenant_id,configuration_id)`,
    `CREATE TABLE IF NOT EXISTS business_action_ledger (
    id text PRIMARY KEY,
    action_id text NOT NULL UNIQUE,
    action text NOT NULL,
    capability_id text,
    actor_id text,
    actor_role text,
    account_id text,
    tenant_id text,
    app_id text,
    api_path text,
    source text,
    task_id text,
    request_id text,
    provider text,
    status text NOT NULL CHECK(status IN ('accepted','queued','running','unknown','completed','failed','cancelled','expired','skipped')),
    result jsonb NOT NULL DEFAULT '{}',
    metadata jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
    'CREATE INDEX IF NOT EXISTS business_action_ledger_time ON business_action_ledger(created_at DESC,id)',
    'CREATE INDEX IF NOT EXISTS business_action_ledger_scope ON business_action_ledger(tenant_id,action,created_at DESC)'
];
