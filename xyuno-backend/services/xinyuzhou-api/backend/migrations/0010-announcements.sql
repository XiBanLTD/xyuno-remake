CREATE TABLE product_announcements (
    tenant_id text NOT NULL,
    id text NOT NULL,
    document jsonb NOT NULL,
    PRIMARY KEY (tenant_id,id)
);
CREATE UNIQUE INDEX product_announcements_id ON product_announcements(id);
CREATE TABLE product_announcement_operations (
    tenant_id text NOT NULL,
    actor_id text NOT NULL,
    operation_id text NOT NULL,
    result jsonb NOT NULL,
    PRIMARY KEY (tenant_id,actor_id,operation_id)
);
CREATE TABLE product_announcement_audit (
    id bigserial PRIMARY KEY,
    tenant_id text NOT NULL,
    actor_id text NOT NULL,
    action text NOT NULL,
    announcement_id text NOT NULL,
    revision integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
