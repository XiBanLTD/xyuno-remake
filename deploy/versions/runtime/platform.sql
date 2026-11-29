-- Explicit minimal local platform/auth baseline. Not a full Python control-plane
-- schema migration: resource adapters and production metadata remain external.
CREATE SCHEMA IF NOT EXISTS platform;
CREATE TABLE IF NOT EXISTS platform.accounts(id text PRIMARY KEY,name text NOT NULL,role text NOT NULL,parent_id text,disabled bigint NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS platform.dealer_plans(dealer_id text PRIMARY KEY REFERENCES platform.accounts(id),expires_at bigint NOT NULL,max_apps bigint NOT NULL DEFAULT 10,max_devices bigint NOT NULL DEFAULT 0,concurrency bigint NOT NULL DEFAULT 10,request_quota bigint NOT NULL DEFAULT 0,concurrency_max bigint NOT NULL DEFAULT 10,concurrency_editable bigint NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS platform.access_keys(id text PRIMARY KEY,account_id text NOT NULL REFERENCES platform.accounts(id),digest text UNIQUE NOT NULL,expires_at bigint NOT NULL,revoked bigint NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS platform.access_audit(actor_id text,action text,target text);
CREATE TABLE IF NOT EXISTS platform.app_owners(sn text PRIMARY KEY,config text,creator_id text);
INSERT INTO platform.accounts(id,name,role) VALUES('root','Local Docker root','superadmin') ON CONFLICT DO NOTHING;
