// Complete mapping of the existing PostgreSQL baseline, including later ALTERs.
// Generated from the reviewed catalog by scripts/generate-orm-schema.py; no DDL is executed.
// Business tables intentionally remain unqualified: the transaction owns search_path.
import { sql } from 'drizzle-orm';
import pg from 'pg';
import type { ConversationSnapshot, ConversationSaveSnapshot } from '../../business/ports/conversations.js';
import type { JobAccount, JobInput, JobResult, JobProblem, ModelRequest, ModelResult } from '../../business/ports/jobs.js';
import type { LiveEvent } from '../../business/ports/conversations-live.js';
import type { Execution, InferenceResult } from '../../business/ports/inference.js';
import type { AdminResult } from '../../business/ports/product-operations-admin.js';
import type { ImportReport } from '../../business/ports/workspace.js';
import type { InvitationResponse } from '../../business/ports/invitations.js';
import type { Catalog } from '../../business/ports/product-commerce.js';
import type { Snapshot } from '../../business/ports/works.js';
import { pgTable, pgSchema, text, integer, boolean, jsonb, timestamp, numeric, doublePrecision, real, date, customType, primaryKey, unique, foreignKey, check, index, uniqueIndex, pgSequence } from 'drizzle-orm/pg-core';

// node-postgres returns int8 as strings. Do not silently lose precision or change API types.
import { int8 } from './int8.js';
// Preserve pg DATE local-midnight parsing and its Date parameter encoding.
const parsePgDate: (value: string) => Date = pg.types.getTypeParser(1082, 'text');
const pgDate = customType<{ data: Date; driverData: string | Date }>({ dataType: () => 'date', fromDriver: value => value instanceof Date ? value : parsePgDate(value) });
const billing = pgSchema('billing');

export const billingEntries = billing.table("entries", {
  id: int8().notNull().default(sql.raw("nextval('billing.entries_id_seq'::regclass)")),
  tenant_id: text().notNull(),
  user_id: text().notNull(),
  operation_id: text().notNull(),
  kind: text().notNull(),
  amount: int8().notNull(),
  held_change: int8().notNull().default(sql.raw("0")),
  reason: text().notNull(),
  metadata: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: "entries_pkey", columns: [t.id] }),
  foreignKey({ name: "entries_tenant_id_user_id_fkey", columns: [t.tenant_id, t.user_id], foreignColumns: [billingWallets.tenant_id, billingWallets.user_id] }),
  unique("entries_tenant_id_user_id_operation_id_key").on(t.tenant_id, t.user_id, t.operation_id),
  index("entries_user_page").using("btree", sql.raw("tenant_id, user_id, id")),
]);

export const billingExecutions = billing.table("executions", {
  tenant_id: text().notNull(),
  user_id: text().notNull(),
  request_id: text().notNull(),
  fingerprint: text().notNull(),
  model: text().notNull(),
  price: jsonb().$type<Record<string, unknown>>().notNull(),
  purpose: text().notNull().default(sql.raw("'user'::text")),
  parent_request_id: text().notNull().default(sql.raw("''::text")),
  status: text().notNull(),
  reserved: int8().notNull().default(sql.raw("0")),
  charged: int8().notNull().default(sql.raw("0")),
  input_characters: int8().notNull().default(sql.raw("0")),
  output_characters: int8(),
  usage: jsonb().$type<unknown>(),
  cost_microcredits: numeric(),
  capped: boolean().notNull().default(sql.raw("false")),
  settlement_fingerprint: text(),
  reason: text().notNull().default(sql.raw("''::text")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  reconcile_after: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("(now() + '24:00:00'::interval)")),
}, t => [
  primaryKey({ name: "executions_pkey", columns: [t.tenant_id, t.user_id, t.request_id] }),
  check("executions_status_check", sql.raw("((status = ANY (ARRAY['reserved'::text, 'pending_usage'::text, 'pending_reconcile'::text, 'settled'::text, 'released'::text])))")),
  foreignKey({ name: "executions_tenant_id_user_id_fkey", columns: [t.tenant_id, t.user_id], foreignColumns: [billingWallets.tenant_id, billingWallets.user_id] }),
  index("billing_pending").using("btree", sql.raw("reconcile_after")).where(sql.raw("(status = ANY (ARRAY['reserved'::text, 'pending_usage'::text, 'pending_reconcile'::text]))")),
]);

export const billingPrices = billing.table("prices", {
  model: text().notNull(),
  mode: text().notNull().default(sql.raw("'free'::text")),
  enabled: boolean().notNull().default(sql.raw("true")),
  unit_price: int8().notNull().default(sql.raw("0")),
  input_price: int8().notNull().default(sql.raw("0")),
  output_price: int8().notNull().default(sql.raw("0")),
  max_charge: int8().notNull().default(sql.raw("0")),
  revision: integer().notNull().default(sql.raw("0")),
  updated_by: text().notNull().default(sql.raw("''::text")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  check("lingxin_no_token_billing", sql.raw("(((model <> 'qwen3.7-plus'::text) OR (mode <> 'tokens'::text)))")),
  check("prices_check", sql.raw("((((mode = 'free'::text) AND (unit_price = 0) AND (input_price = 0) AND (output_price = 0)) OR ((mode = 'per_success'::text) AND (unit_price > 0) AND (input_price = 0) AND (output_price = 0) AND (max_charge > 0)) OR ((mode = ANY (ARRAY['characters'::text, 'tokens'::text])) AND (unit_price = 0) AND ((input_price > 0) OR (output_price > 0)) AND (max_charge > 0))))")),
  check("prices_input_price_check", sql.raw("(((input_price >= 0) AND (input_price <= '9000000000000000'::bigint)))")),
  check("prices_max_charge_check", sql.raw("(((max_charge >= 0) AND (max_charge <= '9000000000000000'::bigint)))")),
  check("prices_mode_check", sql.raw("((mode = ANY (ARRAY['free'::text, 'per_success'::text, 'characters'::text, 'tokens'::text])))")),
  check("prices_output_price_check", sql.raw("(((output_price >= 0) AND (output_price <= '9000000000000000'::bigint)))")),
  primaryKey({ name: "prices_pkey", columns: [t.model] }),
  check("prices_unit_price_check", sql.raw("(((unit_price >= 0) AND (unit_price <= '9000000000000000'::bigint)))")),
]);

export const billingWallets = billing.table("wallets", {
  tenant_id: text().notNull(),
  user_id: text().notNull(),
  balance: int8().notNull().default(sql.raw("0")),
  held: int8().notNull().default(sql.raw("0")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  check("wallets_balance_check", sql.raw("(((balance >= 0) AND (balance <= '9000000000000000'::bigint)))")),
  check("wallets_check", sql.raw("(((held >= 0) AND (held <= balance)))")),
  primaryKey({ name: "wallets_pkey", columns: [t.tenant_id, t.user_id] }),
]);

export const accountActivity = pgTable("account_activity", {
  account_id: text().notNull(),
  total_ms: int8().notNull().default(sql.raw("0")),
  last_active_at: timestamp({ withTimezone: true, mode: 'date' }),
  accounted_until: timestamp({ withTimezone: true, mode: 'date' }),
}, t => [
  foreignKey({ name: "account_activity_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "account_activity_pkey", columns: [t.account_id] }),
  index("account_activity_recent").using("btree", sql.raw("last_active_at")),
]);

export const accountActivityDays = pgTable("account_activity_days", {
  account_id: text().notNull(),
  day: pgDate().notNull(),
  active_ms: int8().notNull().default(sql.raw("0")),
}, t => [
  foreignKey({ name: "account_activity_days_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("account_activity_days_active_ms_check", sql.raw("(((active_ms >= 0) AND (active_ms <= 57600000)))")),
  primaryKey({ name: "account_activity_days_pkey", columns: [t.account_id, t.day] }),
]);

export const accountActivityVisits = pgTable("account_activity_visits", {
  account_id: text().notNull(),
  visit_id: text().notNull(),
  sequence: int8().notNull(),
  last_seen_at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
}, t => [
  foreignKey({ name: "account_activity_visits_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "account_activity_visits_pkey", columns: [t.account_id, t.visit_id] }),
]);

export const accountProfiles = pgTable("account_profiles", {
  id: text().notNull(),
  account_id: text().notNull(),
  category: text().notNull(),
  fact: text().notNull(),
  source_message_ids: jsonb().$type<unknown[]>().notNull().default(sql.raw("'[]'::jsonb")),
  status: text().notNull(),
  revision: integer().notNull().default(sql.raw("0")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "account_profiles_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "account_profiles_pkey", columns: [t.id] }),
  index("account_profiles_owner").using("btree", sql.raw("account_id, id")),
  check("account_profiles_status_check", sql.raw("((status = ANY (ARRAY['inferred'::text, 'confirmed'::text, 'disabled'::text, 'deleted'::text])))")),
]);

export const accountTokens = pgTable("account_tokens", {
  digest: text().notNull(),
  account_id: text().notNull(),
  upstream_token_id: text().notNull(),
  last_seen_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "account_tokens_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "account_tokens_pkey", columns: [t.digest] }),
]);

export const accounts = pgTable("accounts", {
  id: text().notNull(),
  tenant_id: text().notNull(),
  upstream_user_id: text(),
  display: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  preferences: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  profile_settings: jsonb().$type<JobAccount['profile_settings']>().notNull().default(sql.raw("'{\"injection_enabled\": true, \"extraction_enabled\": true}'::jsonb")),
  revision: integer().notNull().default(sql.raw("0")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  xiaohongshu_id: text(),
  registration_source: text().notNull().default(sql.raw("''::text")),
  suspension_reason: text().notNull().default(sql.raw("''::text")),
  freeze_publication_author: boolean().notNull().default(sql.raw("false")),
  product_status: text().notNull().default(sql.raw("'active'::text")),
}, t => [
  primaryKey({ name: "accounts_pkey", columns: [t.id] }),
  check("accounts_registration_source_check", sql.raw("((registration_source = ANY (ARRAY[''::text, 'xiaohongshu'::text, 'invitation'::text])))")),
  unique("accounts_tenant_id_upstream_user_id_key").on(t.tenant_id, t.upstream_user_id),
  check("accounts_xiaohongshu_id_check", sql.raw("((xiaohongshu_id ~ '^[a-z0-9_]{6,15}$'::text))")),
  index("accounts_registration_order").using("btree", sql.raw("created_at DESC, id DESC")),
  uniqueIndex("accounts_xiaohongshu_unique").using("btree", sql.raw("xiaohongshu_id")).where(sql.raw("(xiaohongshu_id IS NOT NULL)")),
]);

export const assetReferences = pgTable("asset_references", {
  asset_id: text().notNull(),
  account_id: text().notNull(),
  kind: text().notNull(),
  resource_id: text().notNull(),
}, t => [
  foreignKey({ name: "asset_references_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  foreignKey({ name: "asset_references_asset_id_fkey", columns: [t.asset_id], foreignColumns: [assets.id] }),
  check("asset_references_kind_check", sql.raw("((kind = ANY (ARRAY['upload'::text, 'work'::text, 'publication'::text, 'conversation'::text, 'save'::text, 'support'::text, 'persona'::text])))")),
  primaryKey({ name: "asset_references_pkey", columns: [t.asset_id, t.account_id, t.kind, t.resource_id] }),
  index("asset_references_resource").using("btree", sql.raw("account_id, kind, resource_id")),
]);

export const assets = pgTable("assets", {
  id: text().notNull(),
  account_id: text().notNull(),
  object_key: text().notNull(),
  status: text().$type<'pending' | 'ready' | 'deleting' | 'deleted'>().notNull(),
  width: integer().notNull(),
  height: integer().notNull(),
  bytes: integer().notNull(),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "assets_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  unique("assets_object_key_key").on(t.object_key),
  primaryKey({ name: "assets_pkey", columns: [t.id] }),
  check("assets_status_check", sql.raw("((status = ANY (ARRAY['pending'::text, 'ready'::text, 'deleting'::text, 'deleted'::text])))")),
]);

export const authIdentities = pgTable("auth_identities", {
  provider: text().notNull(),
  subject: text().notNull(),
  account_id: text().notNull(),
}, t => [
  foreignKey({ name: "auth_identities_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "auth_identities_pkey", columns: [t.provider, t.subject] }),
]);

export const browserSessions = pgTable("browser_sessions", {
  digest: text().notNull(),
  account_id: text().notNull(),
  credential: text(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  idle_until: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
  expires_at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
  support_only: boolean().notNull().default(sql.raw("false")),
}, t => [
  foreignKey({ name: "browser_sessions_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "browser_sessions_pkey", columns: [t.digest] }),
  index("browser_sessions_expiry").using("btree", sql.raw("idle_until")),
]);

export const businessActionLedger = pgTable("business_action_ledger", {
  id: text().notNull(),
  action_id: text().notNull(),
  action: text().notNull(),
  capability_id: text(),
  actor_id: text(),
  actor_role: text(),
  account_id: text(),
  tenant_id: text(),
  app_id: text(),
  api_path: text(),
  source: text(),
  task_id: text(),
  request_id: text(),
  provider: text(),
  status: text().notNull(),
  result: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  metadata: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  unique("business_action_ledger_action_id_key").on(t.action_id),
  primaryKey({ name: "business_action_ledger_pkey", columns: [t.id] }),
  check("business_action_ledger_status_check", sql.raw("((status = ANY (ARRAY['accepted'::text, 'queued'::text, 'running'::text, 'unknown'::text, 'completed'::text, 'failed'::text, 'cancelled'::text, 'expired'::text, 'skipped'::text])))")),
  index("business_action_ledger_scope").using("btree", sql.raw("tenant_id, action, created_at DESC")),
  index("business_action_ledger_time").using("btree", sql.raw("created_at DESC, id")),
]);

export const capabilityPolicies = pgTable("capability_policies", {
  id: text().notNull(),
  capability_id: text().notNull(),
  scope_key: text().notNull(),
  tenant_id: text(),
  app_id: text(),
  configuration_id: text(),
  state: text().notNull(),
  enabled: boolean().notNull().default(sql.raw("true")),
  revision: integer().notNull().default(sql.raw("0")),
  updated_by: text().notNull(),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: "capability_policies_pkey", columns: [t.id] }),
  unique("capability_policies_scope_key_key").on(t.scope_key),
  check("capability_policies_state_check", sql.raw("((state = ANY (ARRAY['enabled'::text, 'sandbox'::text, 'deferred'::text, 'internal'::text])))")),
  index("capability_policies_lookup").using("btree", sql.raw("capability_id, tenant_id, configuration_id")),
]);

export const conversationMemories = pgTable("conversation_memories", {
  id: text().notNull(),
  conversation_id: text().notNull(),
  text: text().notNull(),
  source_message_ids: jsonb().$type<string[]>().notNull().default(sql.raw("'[]'::jsonb")),
  enabled: boolean().notNull().default(sql.raw("true")),
  revision: integer().notNull().default(sql.raw("0")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  origin: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  client_ref: text(),
}, t => [
  foreignKey({ name: "conversation_memories_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  primaryKey({ name: "conversation_memories_pkey", columns: [t.id] }),
  index("conversation_memories_conversation").using("btree", sql.raw("conversation_id, id")),
  uniqueIndex("memories_client_ref").using("btree", sql.raw("conversation_id, client_ref")).where(sql.raw("(client_ref IS NOT NULL)")),
]);

export const conversationReads = pgTable("conversation_reads", {
  account_id: text().notNull(),
  conversation_id: text().notNull(),
  through_seq: integer().notNull().default(sql.raw("0")),
}, t => [
  foreignKey({ name: "conversation_reads_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  foreignKey({ name: "conversation_reads_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  primaryKey({ name: "conversation_reads_pkey", columns: [t.account_id, t.conversation_id] }),
]);

export const conversationSaves = pgTable("conversation_saves", {
  id: text().notNull(),
  conversation_id: text().notNull(),
  name: text().notNull(),
  snapshot: jsonb().$type<ConversationSaveSnapshot>().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "conversation_saves_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  primaryKey({ name: "conversation_saves_pkey", columns: [t.id] }),
  index("conversation_saves_conversation").using("btree", sql.raw("conversation_id, created_at DESC, id DESC")),
]);

export const conversationShares = pgTable("conversation_shares", {
  id: text().notNull(),
  account_id: text().notNull(),
  conversation_id: text().notNull(),
  title: text().notNull(),
  messages: jsonb().$type<unknown>().notNull(),
  active: boolean().notNull().default(sql.raw("true")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "conversation_shares_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  foreignKey({ name: "conversation_shares_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  primaryKey({ name: "conversation_shares_pkey", columns: [t.id] }),
  index("conversation_shares_page").using("btree", sql.raw("account_id, conversation_id, created_at DESC, id DESC")),
]);

export const conversationStates = pgTable("conversation_states", {
  conversation_id: text().notNull(),
  data: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  revision: integer().notNull().default(sql.raw("0")),
  invalidated: boolean().notNull().default(sql.raw("false")),
  saved_at: timestamp({ withTimezone: true, mode: 'date' }),
}, t => [
  foreignKey({ name: "conversation_states_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  primaryKey({ name: "conversation_states_pkey", columns: [t.conversation_id] }),
]);

export const conversationSummaries = pgTable("conversation_summaries", {
  conversation_id: text().notNull(),
  text: text().notNull().default(sql.raw("''::text")),
  covered_through_seq: integer().notNull().default(sql.raw("0")),
  source_revision: integer().notNull().default(sql.raw("0")),
  revision: integer().notNull().default(sql.raw("0")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  memory_notice_id: text(),
  compression_notice_id: text(),
  memory_notice_reason: text(),
}, t => [
  foreignKey({ name: "conversation_summaries_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  primaryKey({ name: "conversation_summaries_pkey", columns: [t.conversation_id] }),
]);

export const conversations = pgTable("conversations", {
  id: text().notNull(),
  account_id: text().notNull(),
  work_id: text(),
  title: text().notNull(),
  kind: text().notNull(),
  work_snapshot: jsonb().$type<ConversationSnapshot>().notNull(),
  persona_snapshot: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  configuration_id: text().notNull().default(sql.raw("''::text")),
  model: text().notNull().default(sql.raw("'qwen3.7-plus'::text")),
  revision: integer().notNull().default(sql.raw("0")),
  next_seq: integer().notNull().default(sql.raw("1")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  player_defaults: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  appearance: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  appearance_revision: integer().notNull().default(sql.raw("0")),
  chat_options: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  client_ref: text(),
}, t => [
  foreignKey({ name: "conversations_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("conversations_kind_check", sql.raw("((kind = ANY (ARRAY['character'::text, 'story'::text])))")),
  primaryKey({ name: "conversations_pkey", columns: [t.id] }),
  uniqueIndex("conversations_client_ref").using("btree", sql.raw("account_id, client_ref")).where(sql.raw("(client_ref IS NOT NULL)")),
  index("conversations_owner").using("btree", sql.raw("account_id, id")),
]);

export const dashboardOnlineSnapshots = pgTable("dashboard_online_snapshots", {
  id: text().notNull(),
  tenant_id: text(),
  captured_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  logged_in_count: integer().notNull(),
  guest_count: integer().notNull(),
  active_sessions: integer().notNull(),
  running_tasks: integer().notNull(),
  voice_playing: integer().notNull(),
}, t => [
  check("dashboard_online_snapshots_active_sessions_check", sql.raw("((active_sessions >= 0))")),
  check("dashboard_online_snapshots_guest_count_check", sql.raw("((guest_count >= 0))")),
  check("dashboard_online_snapshots_logged_in_count_check", sql.raw("((logged_in_count >= 0))")),
  primaryKey({ name: "dashboard_online_snapshots_pkey", columns: [t.id] }),
  check("dashboard_online_snapshots_running_tasks_check", sql.raw("((running_tasks >= 0))")),
  check("dashboard_online_snapshots_voice_playing_check", sql.raw("((voice_playing >= 0))")),
  index("dashboard_online_snapshots_time").using("btree", sql.raw("captured_at, tenant_id")),
]);

export const dashboardPresence = pgTable("dashboard_presence", {
  presence_id: text().notNull(),
  account_id: text(),
  tenant_id: text(),
  kind: text().notNull(),
  active_session: boolean().notNull().default(sql.raw("false")),
  voice_playing: boolean().notNull().default(sql.raw("false")),
  last_seen_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "dashboard_presence_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }).onDelete("cascade"),
  check("dashboard_presence_check", sql.raw("((((kind = 'login'::text) AND (account_id IS NOT NULL)) OR ((kind = 'guest'::text) AND (account_id IS NULL))))")),
  check("dashboard_presence_kind_check", sql.raw("((kind = ANY (ARRAY['login'::text, 'guest'::text])))")),
  primaryKey({ name: "dashboard_presence_pkey", columns: [t.presence_id] }),
  index("dashboard_presence_recent").using("btree", sql.raw("last_seen_at, kind")),
]);

export const dashboardWeightAudits = pgTable("dashboard_weight_audits", {
  id: text().notNull(),
  actor_id: text().notNull(),
  tenant_id: text().notNull(),
  publication_id: text().notNull(),
  action: text().notNull(),
  old_multiplier_bps: integer().notNull(),
  new_multiplier_bps: integer().notNull(),
  reason: text().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  check("dashboard_weight_audits_action_check", sql.raw("((action = ANY (ARRAY['boost'::text, 'revoke'::text])))")),
  check("dashboard_weight_audits_new_multiplier_bps_check", sql.raw("((new_multiplier_bps = ANY (ARRAY[10000, 15000, 20000, 25000, 30000])))")),
  check("dashboard_weight_audits_old_multiplier_bps_check", sql.raw("((old_multiplier_bps = ANY (ARRAY[10000, 15000, 20000, 25000, 30000])))")),
  primaryKey({ name: "dashboard_weight_audits_pkey", columns: [t.id] }),
  check("dashboard_weight_audits_reason_check", sql.raw("(((length(reason) >= 1) AND (length(reason) <= 2000)))")),
  index("dashboard_weight_audits_publication").using("btree", sql.raw("publication_id, created_at DESC")),
]);

export const emailAccounts = pgTable("email_accounts", {
  email: text().notNull(),
  account_id: text().notNull(),
  password_hash: text().notNull(),
  credential: text(),
  allocation_subject: text(),
  consent_version: text().notNull(),
  invitation: text().notNull().default(sql.raw("''::text")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "email_accounts_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  unique("email_accounts_account_id_key").on(t.account_id),
  unique("email_accounts_allocation_subject_key").on(t.allocation_subject),
  primaryKey({ name: "email_accounts_pkey", columns: [t.email] }),
  check("email_allocation_pair", sql.raw("(((credential IS NULL) = (allocation_subject IS NULL)))")),
]);

export const emailAuthLimits = pgTable("email_auth_limits", {
  bucket: text().notNull(),
  hits: integer().notNull(),
  until_at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
}, t => [
  primaryKey({ name: "email_auth_limits_pkey", columns: [t.bucket] }),
  index("email_auth_limits_expiry").using("btree", sql.raw("until_at")),
]);

export const emailChallenges = pgTable("email_challenges", {
  email_key: text().notNull(),
  generation: text().notNull(),
  digest: text().notNull(),
  state: text().notNull(),
  attempts: integer().notNull().default(sql.raw("0")),
  issued_at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
  expires_at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
  resend_at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
}, t => [
  primaryKey({ name: "email_challenges_pkey", columns: [t.email_key] }),
  check("email_challenges_state_check", sql.raw("((state = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text, 'used'::text])))")),
]);

export const generationEvents = pgTable("generation_events", {
  seq: int8().notNull().default(sql.raw("nextval('generation_events_seq_seq'::regclass)")),
  job_id: text().notNull(),
  payload: jsonb().$type<LiveEvent['payload']>().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "generation_events_job_id_fkey", columns: [t.job_id], foreignColumns: [generationJobs.id] }).onDelete("cascade"),
  primaryKey({ name: "generation_events_pkey", columns: [t.seq] }),
  index("generation_events_expiry").using("btree", sql.raw("created_at")),
  index("generation_events_job_seq").using("btree", sql.raw("job_id, seq")),
]);

export const generationJobs = pgTable("generation_jobs", {
  id: text().notNull(),
  account_id: text().notNull(),
  conversation_id: text(),
  request_id: text().notNull(),
  kind: text().notNull(),
  fingerprint: text().notNull(),
  input: jsonb().$type<JobInput>().notNull(),
  source_revision: integer(),
  status: text().notNull(),
  result: jsonb().$type<JobResult>(),
  error: jsonb().$type<JobProblem>(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  credential: text(),
  lease_owner: text(),
  lease_until: timestamp({ withTimezone: true, mode: 'date' }),
  attempts: integer().notNull().default(sql.raw("0")),
  not_before: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  action_id: text(),
}, t => [
  foreignKey({ name: "generation_jobs_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  unique("generation_jobs_account_id_request_id_key").on(t.account_id, t.request_id),
  foreignKey({ name: "generation_jobs_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  primaryKey({ name: "generation_jobs_pkey", columns: [t.id] }),
  check("generation_jobs_status_check", sql.raw("((status = ANY (ARRAY['pending'::text, 'running'::text, 'completed'::text, 'failed'::text, 'cancelled'::text])))")),
  uniqueIndex("conversation_active_job").using("btree", sql.raw("conversation_id")).where(sql.raw("((status = ANY (ARRAY['pending'::text, 'running'::text])) AND (kind = ANY (ARRAY['turn'::text, 'summary'::text, 'candidate'::text])))")),
  index("conversation_job_history").using("btree", sql.raw("conversation_id, created_at DESC")),
  index("generation_jobs_account_running").using("btree", sql.raw("account_id, lease_until")).where(sql.raw("(status = 'running'::text)")),
  index("generation_jobs_inner_os_message").using("btree", sql.raw("conversation_id, ((input #>> '{target,id}'::text[])), created_at DESC")).where(sql.raw("(kind = 'inner_os'::text)")),
  index("generation_jobs_schedulable").using("btree", sql.raw("not_before, lease_until, account_id")).where(sql.raw("(status = ANY (ARRAY['pending'::text, 'running'::text]))")),
]);

export const generationSteps = pgTable("generation_steps", {
  job_id: text().notNull(),
  name: text().notNull(),
  request_id: text().notNull(),
  request: jsonb().$type<ModelRequest>().notNull(),
  result: jsonb().$type<ModelResult>(),
  metadata: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  reuse_key: text(),
}, t => [
  foreignKey({ name: "generation_steps_job_id_fkey", columns: [t.job_id], foreignColumns: [generationJobs.id] }).onDelete("cascade"),
  primaryKey({ name: "generation_steps_pkey", columns: [t.job_id, t.name] }),
  index("generation_steps_summary_reuse").using("btree", sql.raw("reuse_key")).where(sql.raw("((reuse_key IS NOT NULL) AND (result IS NOT NULL))")),
]);

export const idempotency = pgTable("idempotency", {
  account_id: text().notNull(),
  key: text().notNull(),
  fingerprint: text().notNull(),
  result: jsonb().$type<unknown>().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "idempotency_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "idempotency_pkey", columns: [t.account_id, t.key] }),
]);

export const legacyAssets = pgTable("legacy_assets", {
  account_id: text().notNull(),
  legacy_id: text().notNull(),
  asset_id: text().notNull(),
}, t => [
  foreignKey({ name: "legacy_assets_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  foreignKey({ name: "legacy_assets_asset_id_fkey", columns: [t.asset_id], foreignColumns: [assets.id] }),
  primaryKey({ name: "legacy_assets_pkey", columns: [t.account_id, t.legacy_id] }),
]);

export const messageCandidates = pgTable("message_candidates", {
  id: text().notNull(),
  conversation_id: text().notNull(),
  anchor_message_id: text().notNull(),
  content: text().notNull(),
  source_revision: integer().notNull(),
  job_id: text(),
  state_snapshot: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "message_candidates_anchor_message_id_fkey", columns: [t.anchor_message_id], foreignColumns: [messages.id] }).onDelete("cascade"),
  foreignKey({ name: "message_candidates_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  primaryKey({ name: "message_candidates_pkey", columns: [t.id] }),
  index("message_candidates_anchor").using("btree", sql.raw("conversation_id, anchor_message_id, created_at, id")),
  index("message_candidates_page").using("btree", sql.raw("conversation_id, created_at, id")),
]);

export const messages = pgTable("messages", {
  id: text().notNull(),
  conversation_id: text().notNull(),
  seq: integer().notNull(),
  role: text().notNull(),
  content: text().notNull(),
  request_id: text(),
  state_snapshot: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  active: boolean().notNull().default(sql.raw("true")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  generation_request_id: text(),
}, t => [
  foreignKey({ name: "messages_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  unique("messages_conversation_id_seq_key").on(t.conversation_id, t.seq),
  primaryKey({ name: "messages_pkey", columns: [t.id] }),
  check("messages_role_check", sql.raw("((role = ANY (ARRAY['user'::text, 'assistant'::text, 'narrator'::text])))")),
  index("messages_active_seq").using("btree", sql.raw("conversation_id, seq")).where(sql.raw("active")),
]);

export const migrationImports = pgTable("migration_imports", {
  account_id: text().notNull(),
  source: text().notNull(),
  source_digest: text().notNull(),
  report: jsonb().$type<ImportReport>().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "migration_imports_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "migration_imports_pkey", columns: [t.account_id, t.source] }),
]);

export const migrationSnapshots = pgTable("migration_snapshots", {
  account_id: text().notNull(),
  source: text().notNull(),
  source_digest: text().notNull(),
  snapshot: jsonb().$type<unknown>().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "migration_snapshots_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "migration_snapshots_pkey", columns: [t.account_id, t.source] }),
]);

export const modelProviders = pgTable("model_providers", {
  id: text().notNull(),
  name: text().notNull(),
  base_url: text().notNull(),
  credential: text().notNull(),
  enabled: boolean().notNull().default(sql.raw("true")),
  revision: integer().notNull().default(sql.raw("0")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  concurrency_limit: integer().notNull().default(sql.raw("0")),
}, t => [
  check("model_providers_concurrency_limit_check", sql.raw("(((concurrency_limit >= 0) AND (concurrency_limit <= 10000)))")),
  primaryKey({ name: "model_providers_pkey", columns: [t.id] }),
]);

export const modelRoutes = pgTable("model_routes", {
  id: text().notNull(),
  provider_id: text().notNull(),
  upstream_model: text().notNull(),
  context_tokens: integer().notNull(),
  output_tokens: integer().notNull(),
  output_parameter: text().notNull(),
  allowed_tenants: text().array().notNull().default(sql.raw("'{}'::text[]")),
  allowed_configurations: text().array().notNull().default(sql.raw("'{}'::text[]")),
  enabled: boolean().notNull().default(sql.raw("true")),
  revision: integer().notNull().default(sql.raw("0")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  check("model_routes_check", sql.raw("(((output_tokens > 0) AND (output_tokens < context_tokens)))")),
  check("model_routes_context_tokens_check", sql.raw("(((context_tokens >= 2048) AND (context_tokens <= 2000000)))")),
  check("model_routes_output_parameter_check", sql.raw("((output_parameter = ANY (ARRAY['max_tokens'::text, 'max_completion_tokens'::text])))")),
  primaryKey({ name: "model_routes_pkey", columns: [t.id] }),
  foreignKey({ name: "model_routes_provider_id_fkey", columns: [t.provider_id], foreignColumns: [modelProviders.id] }),
]);

export const personalWorks = pgTable("personal_works", {
  id: text().notNull(),
  account_id: text().notNull(),
  kind: text().notNull(),
  name: text().notNull(),
  content: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  source_publication_id: text(),
  revision: integer().notNull().default(sql.raw("0")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  author_name: text(),
  client_ref: text(),
}, t => [
  foreignKey({ name: "personal_works_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("personal_works_kind_check", sql.raw("((kind = ANY (ARRAY['character'::text, 'story'::text])))")),
  primaryKey({ name: "personal_works_pkey", columns: [t.id] }),
  index("personal_works_owner").using("btree", sql.raw("account_id, id")),
  uniqueIndex("works_client_ref").using("btree", sql.raw("account_id, client_ref")).where(sql.raw("(client_ref IS NOT NULL)")),
]);

export const personas = pgTable("personas", {
  id: text().notNull(),
  account_id: text().notNull(),
  name: text().notNull(),
  description: text().notNull().default(sql.raw("''::text")),
  revision: integer().notNull().default(sql.raw("0")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  avatar_asset_id: text(),
  client_ref: text(),
}, t => [
  foreignKey({ name: "personas_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  foreignKey({ name: "personas_avatar_asset_id_fkey", columns: [t.avatar_asset_id], foreignColumns: [assets.id] }),
  primaryKey({ name: "personas_pkey", columns: [t.id] }),
  uniqueIndex("personas_client_ref").using("btree", sql.raw("account_id, client_ref")).where(sql.raw("(client_ref IS NOT NULL)")),
  index("personas_owner").using("btree", sql.raw("account_id, id")),
]);

export const productActivities = pgTable("product_activities", {
  id: text().notNull(),
  tenant_id: text().notNull(),
  title: text().notNull(),
  description: text().notNull().default(sql.raw("''::text")),
  primary_reward: int8().notNull().default(sql.raw("0")),
  secondary_reward: int8().notNull().default(sql.raw("0")),
  enabled: boolean().notNull().default(sql.raw("true")),
  starts_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  ends_at: timestamp({ withTimezone: true, mode: 'date' }),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: "product_activities_pkey", columns: [t.id] }),
  check("product_activities_primary_reward_check", sql.raw("((primary_reward >= 0))")),
  check("product_activities_secondary_reward_check", sql.raw("((secondary_reward >= 0))")),
]);

export const productAdminRequests = pgTable("product_admin_requests", {
  actor_id: text().notNull(),
  request_id: text().notNull(),
  fingerprint: text().notNull(),
  result: jsonb().$type<AdminResult>().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: "product_admin_requests_pkey", columns: [t.actor_id, t.request_id] }),
]);

export const productAlbums = pgTable("product_albums", {
  id: text().notNull(),
  account_id: text().notNull(),
  name: text().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  description: text().notNull().default(sql.raw("''::text")),
}, t => [
  foreignKey({ name: "product_albums_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_albums_pkey", columns: [t.id] }),
  index("product_albums_owner").using("btree", sql.raw("account_id, id")),
]);

export const productCatalog = pgTable("product_catalog", {
  id: text().notNull(),
  tenant_id: text().notNull(),
  name: text().notNull(),
  kind: text().notNull(),
  price: int8().notNull(),
  config: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  enabled: boolean().notNull().default(sql.raw("true")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  beneficiary_id: text(),
  share_bps: integer().notNull().default(sql.raw("0")),
}, t => [
  foreignKey({ name: "product_catalog_beneficiary_id_fkey", columns: [t.beneficiary_id], foreignColumns: [accounts.id] }),
  check("product_catalog_kind_check", sql.raw("((kind = ANY (ARRAY['credits'::text, 'membership'::text, 'decoration'::text])))")),
  primaryKey({ name: "product_catalog_pkey", columns: [t.id] }),
  check("product_catalog_price_check", sql.raw("((price >= 0))")),
  check("product_catalog_share_bps_check", sql.raw("(((share_bps >= 0) AND (share_bps <= 10000)))")),
]);

export const productCdk = pgTable("product_cdk", {
  id: text().notNull(),
  tenant_id: text().notNull(),
  code_hash: text().notNull(),
  amount: int8().notNull(),
  max_uses: integer().notNull(),
  uses: integer().notNull().default(sql.raw("0")),
  expires_at: timestamp({ withTimezone: true, mode: 'date' }),
  enabled: boolean().notNull().default(sql.raw("true")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  created_by: text(),
  batch_id: text(),
  revoked_at: timestamp({ withTimezone: true, mode: 'date' }),
  revoked_by: text(),
}, t => [
  check("product_cdk_amount_check", sql.raw("((amount > 0))")),
  unique("product_cdk_code_hash_key").on(t.code_hash),
  check("product_cdk_max_uses_check", sql.raw("((max_uses > 0))")),
  primaryKey({ name: "product_cdk_pkey", columns: [t.id] }),
  index("product_cdk_batch_idx").using("btree", sql.raw("batch_id")).where(sql.raw("(batch_id IS NOT NULL)")),
  index("product_cdk_created_idx").using("btree", sql.raw("created_at DESC, id DESC")),
  index("product_cdk_tenant_created_idx").using("btree", sql.raw("tenant_id, created_at DESC, id DESC")),
]);

export const productCdkClaims = pgTable("product_cdk_claims", {
  code_id: text().notNull(),
  account_id: text().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_cdk_claims_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  foreignKey({ name: "product_cdk_claims_code_id_fkey", columns: [t.code_id], foreignColumns: [productCdk.id] }),
  primaryKey({ name: "product_cdk_claims_pkey", columns: [t.code_id, t.account_id] }),
  index("product_cdk_claims_created_idx").using("btree", sql.raw("code_id, created_at DESC, account_id DESC")),
]);

export const productCheckins = pgTable("product_checkins", {
  account_id: text().notNull(),
  day: pgDate().notNull(),
  amount: int8().notNull(),
}, t => [
  foreignKey({ name: "product_checkins_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_checkins_pkey", columns: [t.account_id, t.day] }),
]);

export const productCollections = pgTable("product_collections", {
  id: text().notNull(),
  account_id: text().notNull(),
  publication_id: text(),
  work_id: text(),
  album_id: text(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_collections_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  foreignKey({ name: "product_collections_album_id_fkey", columns: [t.album_id], foreignColumns: [productAlbums.id] }).onDelete("set null"),
  check("product_collections_check", sql.raw("(((publication_id IS NULL) <> (work_id IS NULL)))")),
  primaryKey({ name: "product_collections_pkey", columns: [t.id] }),
  uniqueIndex("product_collection_publication").using("btree", sql.raw("account_id, publication_id")).where(sql.raw("(publication_id IS NOT NULL)")),
  uniqueIndex("product_collection_work").using("btree", sql.raw("account_id, work_id")).where(sql.raw("(work_id IS NOT NULL)")),
  index("product_collections_album").using("btree", sql.raw("account_id, album_id")),
  index("product_collections_album_id").using("btree", sql.raw("album_id")),
  index("product_collections_owner").using("btree", sql.raw("account_id, id")),
]);

export const productComments = pgTable("product_comments", {
  id: text().notNull(),
  account_id: text().notNull(),
  target_type: text().notNull(),
  target_id: text().notNull(),
  text: text().notNull(),
  mentions: jsonb().$type<string[]>().notNull().default(sql.raw("'[]'::jsonb")),
  status: text().notNull().default(sql.raw("'active'::text")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  parent_id: text(),
}, t => [
  foreignKey({ name: "product_comments_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  foreignKey({ name: "product_comments_parent_id_fkey", columns: [t.parent_id], foreignColumns: [t.id] }),
  primaryKey({ name: "product_comments_pkey", columns: [t.id] }),
  check("product_comments_status_check", sql.raw("((status = ANY (ARRAY['active'::text, 'hidden'::text, 'deleted'::text])))")),
  check("product_comments_target_type_check", sql.raw("((target_type = ANY (ARRAY['post'::text, 'publication'::text])))")),
  index("product_comments_target").using("btree", sql.raw("target_type, target_id, id")),
  index("product_comment_parent").using("btree", sql.raw("parent_id")).where(sql.raw("(parent_id IS NOT NULL)")),
  index("product_comments_timeline").using("btree", sql.raw("target_type, target_id, created_at DESC, id DESC")),
]);

export const productCreators = pgTable("product_creators", {
  id: text().notNull(),
  account_id: text().notNull(),
  statement: text().notNull(),
  status: text().notNull(),
  reason: text().notNull().default(sql.raw("''::text")),
  reviewed_by: text(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_creators_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  unique("product_creators_account_id_key").on(t.account_id),
  primaryKey({ name: "product_creators_pkey", columns: [t.id] }),
  check("product_creators_status_check", sql.raw("((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))")),
]);

export const productEarnings = pgTable("product_earnings", {
  id: text().notNull(),
  account_id: text().notNull(),
  order_id: text().notNull(),
  amount: int8().notNull(),
  status: text().notNull().default(sql.raw("'pending'::text")),
  available_at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
  settled_at: timestamp({ withTimezone: true, mode: 'date' }),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_earnings_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("product_earnings_amount_check", sql.raw("((amount > 0))")),
  foreignKey({ name: "product_earnings_order_id_fkey", columns: [t.order_id], foreignColumns: [productOrders.id] }),
  unique("product_earnings_order_id_key").on(t.order_id),
  primaryKey({ name: "product_earnings_pkey", columns: [t.id] }),
  check("product_earnings_status_check", sql.raw("((status = ANY (ARRAY['pending'::text, 'settled'::text, 'cancelled'::text])))")),
]);

export const productEntitlements = pgTable("product_entitlements", {
  id: text().notNull(),
  account_id: text().notNull(),
  order_id: text(),
  kind: text().notNull(),
  product_id: text().notNull(),
  config: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  starts_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  expires_at: timestamp({ withTimezone: true, mode: 'date' }),
  revoked: boolean().notNull().default(sql.raw("false")),
  equipped: boolean().notNull().default(sql.raw("false")),
}, t => [
  foreignKey({ name: "product_entitlements_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("product_entitlements_kind_check", sql.raw("((kind = ANY (ARRAY['membership'::text, 'decoration'::text])))")),
  unique("product_entitlements_order_id_key").on(t.order_id),
  primaryKey({ name: "product_entitlements_pkey", columns: [t.id] }),
]);

export const productEventReceipts = pgTable("product_event_receipts", {
  account_id: text().notNull(),
  through_seq: int8().notNull().default(sql.raw("0")),
  category: text().notNull().default(sql.raw("'all'::text")),
}, t => [
  foreignKey({ name: "product_event_receipts_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_event_receipts_pkey", columns: [t.account_id, t.category] }),
]);

export const productEvents = pgTable("product_events", {
  seq: int8().notNull().default(sql.raw("nextval('product_events_seq_seq'::regclass)")),
  account_id: text().notNull(),
  kind: text().notNull(),
  resource_id: text().notNull(),
  payload: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_events_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_events_pkey", columns: [t.seq] }),
  index("product_events_owner").using("btree", sql.raw("account_id, seq")),
  index("product_events_support_seq").using("btree", sql.raw("seq")).where(sql.raw("(kind = ANY (ARRAY['support_ticket_changed'::text, 'support_reply'::text]))")),
  uniqueIndex("notice_recipient").using("btree", sql.raw("resource_id, account_id")).where(sql.raw("(kind = 'system_notice'::text)")),
]);

export const productHistory = pgTable("product_history", {
  account_id: text().notNull(),
  publication_id: text().notNull(),
  seen_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_history_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_history_pkey", columns: [t.account_id, t.publication_id] }),
]);

export const productInvitePolicies = pgTable("product_invite_policies", {
  tenant_id: text().notNull(),
  bind_reward: int8().notNull().default(sql.raw("0")),
  conversation_reward: int8().notNull().default(sql.raw("0")),
  enabled: boolean().notNull().default(sql.raw("false")),
  revision: integer().notNull().default(sql.raw("1")),
  updated_by: text().notNull(),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  check("product_invite_policies_bind_reward_check", sql.raw("((bind_reward >= 0))")),
  check("product_invite_policies_conversation_reward_check", sql.raw("((conversation_reward >= 0))")),
  primaryKey({ name: "product_invite_policies_pkey", columns: [t.tenant_id] }),
]);

export const productInvites = pgTable("product_invites", {
  account_id: text().notNull(),
  code: text().notNull(),
  inviter_id: text(),
  bound_at: timestamp({ withTimezone: true, mode: 'date' }),
  reward_snapshot: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  conversation_claimed_at: timestamp({ withTimezone: true, mode: 'date' }),
}, t => [
  foreignKey({ name: "product_invites_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("product_invites_check", sql.raw("((account_id IS DISTINCT FROM inviter_id))")),
  unique("product_invites_code_key").on(t.code),
  foreignKey({ name: "product_invites_inviter_id_fkey", columns: [t.inviter_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_invites_pkey", columns: [t.account_id] }),
  index("product_invites_inviter").using("btree", sql.raw("inviter_id")),
]);

export const productLikeNotifications = pgTable("product_like_notifications", {
  account_id: text().notNull(),
  target_id: text().notNull(),
  recipient_id: text().notNull(),
  like_count: integer().notNull(),
  due_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("(now() + '00:01:00'::interval)")),
  payload: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
}, t => [
  foreignKey({ name: "product_like_notifications_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("product_like_notifications_like_count_check", sql.raw("((like_count > 0))")),
  primaryKey({ name: "product_like_notifications_pkey", columns: [t.account_id, t.target_id] }),
  foreignKey({ name: "product_like_notifications_recipient_id_fkey", columns: [t.recipient_id], foreignColumns: [accounts.id] }),
  index("product_like_notifications_due").using("btree", sql.raw("recipient_id, due_at")),
]);

export const productLikes = pgTable("product_likes", {
  account_id: text().notNull(),
  target_type: text().notNull(),
  target_id: text().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  like_count: integer().notNull().default(sql.raw("1")),
}, t => [
  foreignKey({ name: "product_likes_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("product_likes_like_count_check", sql.raw("((like_count > 0))")),
  primaryKey({ name: "product_likes_pkey", columns: [t.account_id, t.target_type, t.target_id] }),
  check("product_likes_target_type_check", sql.raw("((target_type = ANY (ARRAY['post'::text, 'publication'::text])))")),
]);

export const productMigrations = pgTable("product_migrations", {
  account_id: text().notNull(),
  name: text().notNull(),
  report: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_migrations_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_migrations_pkey", columns: [t.account_id, t.name] }),
]);

export const productOperations = pgTable("product_operations", {
  id: text().notNull(),
  actor_id: text().notNull(),
  tenant_id: text().notNull(),
  action: text().notNull(),
  resource_id: text().notNull(),
  details: jsonb().$type<Record<string, unknown>>().notNull().default(sql.raw("'{}'::jsonb")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: "product_operations_pkey", columns: [t.id] }),
  index("product_operations_resource").using("btree", sql.raw("resource_id, created_at DESC, id DESC")),
]);

export const productOrders = pgTable("product_orders", {
  id: text().notNull(),
  account_id: text().notNull(),
  product_id: text().notNull(),
  snapshot: jsonb().$type<Catalog>().notNull(),
  status: text().notNull().default(sql.raw("'pending'::text")),
  payment_mode: text().notNull().default(sql.raw("'sandbox'::text")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  paid_at: timestamp({ withTimezone: true, mode: 'date' }),
  refunded_at: timestamp({ withTimezone: true, mode: 'date' }),
}, t => [
  foreignKey({ name: "product_orders_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("product_orders_payment_mode_v34", sql.raw("((payment_mode = ANY (ARRAY['sandbox'::text, 'wechat'::text, 'alipay'::text, 'apple'::text])))")),
  primaryKey({ name: "product_orders_pkey", columns: [t.id] }),
  check("product_orders_status_check", sql.raw("((status = ANY (ARRAY['pending'::text, 'paid'::text, 'refunded'::text, 'cancelled'::text])))")),
  index("product_orders_owner").using("btree", sql.raw("account_id, id")),
  index("product_orders_payment_owner").using("btree", sql.raw("account_id, product_id")).where(sql.raw("(payment_mode <> 'sandbox'::text)")),
]);

export const productParticipations = pgTable("product_participations", {
  id: text().notNull(),
  activity_id: text().notNull(),
  account_id: text().notNull(),
  primary_claimed: boolean().notNull().default(sql.raw("false")),
  secondary_claimed: boolean().notNull().default(sql.raw("false")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  review_status: text().notNull().default(sql.raw("'pending'::text")),
  evidence: text().notNull().default(sql.raw("''::text")),
  review_reason: text().notNull().default(sql.raw("''::text")),
  reviewed_by: text(),
}, t => [
  foreignKey({ name: "product_participations_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  unique("product_participations_activity_id_account_id_key").on(t.activity_id, t.account_id),
  foreignKey({ name: "product_participations_activity_id_fkey", columns: [t.activity_id], foreignColumns: [productActivities.id] }),
  primaryKey({ name: "product_participations_pkey", columns: [t.id] }),
  check("product_participations_review_status_check", sql.raw("((review_status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))")),
]);

export const productPosts = pgTable("product_posts", {
  id: text().notNull(),
  account_id: text().notNull(),
  text: text().notNull(),
  publication_id: text(),
  status: text().notNull().default(sql.raw("'active'::text")),
  visibility: text().notNull().default(sql.raw("'friends'::text")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_posts_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_posts_pkey", columns: [t.id] }),
  check("product_posts_status_check", sql.raw("((status = ANY (ARRAY['active'::text, 'hidden'::text, 'deleted'::text])))")),
  check("product_posts_visibility_check", sql.raw("((visibility = ANY (ARRAY['public'::text, 'friends'::text])))")),
]);

export const productReadReceipts = pgTable("product_read_receipts", {
  account_id: text().notNull(),
  publication_id: text().notNull(),
  counted_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_read_receipts_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_read_receipts_pkey", columns: [t.account_id, t.publication_id] }),
]);

export const productRelations = pgTable("product_relations", {
  id: text().notNull(),
  account_id: text().notNull(),
  target_id: text().notNull(),
  kind: text().notNull(),
  status: text().notNull().default(sql.raw("'active'::text")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_relations_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  unique("product_relations_account_id_target_id_kind_key").on(t.account_id, t.target_id, t.kind),
  check("product_relations_check", sql.raw("((account_id <> target_id))")),
  check("product_relations_kind_check", sql.raw("((kind = ANY (ARRAY['follow'::text, 'block'::text, 'friend_request'::text])))")),
  primaryKey({ name: "product_relations_pkey", columns: [t.id] }),
  check("product_relations_status_check", sql.raw("((status = ANY (ARRAY['active'::text, 'pending'::text, 'accepted'::text])))")),
  foreignKey({ name: "product_relations_target_id_fkey", columns: [t.target_id], foreignColumns: [accounts.id] }),
  index("product_relations_target").using("btree", sql.raw("target_id, kind, account_id")),
]);

export const productReports = pgTable("product_reports", {
  id: text().notNull(),
  account_id: text().notNull(),
  target_type: text().notNull(),
  target_id: text().notNull(),
  target_account_id: text().notNull(),
  reason: text().notNull(),
  status: text().notNull().default(sql.raw("'open'::text")),
  resolution: text().notNull().default(sql.raw("''::text")),
  reviewed_by: text(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  target_revision: integer(),
  target_review_id: text(),
  conclusion: text(),
  disposition: text(),
}, t => [
  foreignKey({ name: "product_reports_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("product_reports_conclusion_check", sql.raw("((conclusion = ANY (ARRAY['upheld'::text, 'dismissed'::text])))")),
  check("product_reports_disposition_check", sql.raw("((disposition = ANY (ARRAY['none'::text, 'hide'::text, 'suspend'::text, 'hide_suspend'::text, 'reject_review'::text])))")),
  primaryKey({ name: "product_reports_pkey", columns: [t.id] }),
  check("product_reports_status_check", sql.raw("((status = ANY (ARRAY['open'::text, 'resolved'::text])))")),
  foreignKey({ name: "product_reports_target_account_id_fkey", columns: [t.target_account_id], foreignColumns: [accounts.id] }),
  index("product_reports_owner").using("btree", sql.raw("account_id, id")),
]);

export const productReviews = pgTable("product_reviews", {
  id: text().notNull(),
  account_id: text().notNull(),
  work_id: text().notNull(),
  publication_id: text().notNull(),
  source_revision: integer().notNull(),
  snapshot: jsonb().$type<Snapshot>().notNull(),
  requested_visibility: text().notNull(),
  status: text().notNull().default(sql.raw("'pending'::text")),
  reason: text().notNull().default(sql.raw("''::text")),
  reviewed_by: text(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  decided_at: timestamp({ withTimezone: true, mode: 'date' }),
}, t => [
  foreignKey({ name: "product_reviews_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_reviews_pkey", columns: [t.id] }),
  check("product_reviews_requested_visibility_check", sql.raw("((requested_visibility = ANY (ARRAY['public'::text, 'unlisted'::text, 'private'::text])))")),
  check("product_reviews_status_check", sql.raw("((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text])))")),
  index("product_approved_publication_review").using("btree", sql.raw("publication_id, decided_at")).where(sql.raw("(status = 'approved'::text)")),
  uniqueIndex("product_review_pending").using("btree", sql.raw("publication_id")).where(sql.raw("(status = 'pending'::text)")),
]);

export const productSafety = pgTable("product_safety", {
  account_id: text().notNull(),
  age: integer(),
  youth_enabled: boolean().notNull().default(sql.raw("false")),
  pin_hash: text(),
  attempts: integer().notNull().default(sql.raw("0")),
  locked_until: timestamp({ withTimezone: true, mode: 'date' }),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_safety_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("product_safety_age_check", sql.raw("(((age >= 1) AND (age <= 120)))")),
  primaryKey({ name: "product_safety_pkey", columns: [t.account_id] }),
]);

export const productThreadMembers = pgTable("product_thread_members", {
  thread_id: text().notNull(),
  account_id: text().notNull(),
  active: boolean().notNull().default(sql.raw("true")),
  through_seq: integer().notNull().default(sql.raw("0")),
  joined_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_thread_members_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_thread_members_pkey", columns: [t.thread_id, t.account_id] }),
  foreignKey({ name: "product_thread_members_thread_id_fkey", columns: [t.thread_id], foreignColumns: [productThreads.id] }).onDelete("cascade"),
  index("product_thread_members_account").using("btree", sql.raw("account_id")),
]);

export const productThreadMessages = pgTable("product_thread_messages", {
  id: text().notNull(),
  thread_id: text().notNull(),
  account_id: text().notNull(),
  seq: integer().notNull(),
  text: text().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_thread_messages_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_thread_messages_pkey", columns: [t.id] }),
  foreignKey({ name: "product_thread_messages_thread_id_fkey", columns: [t.thread_id], foreignColumns: [productThreads.id] }).onDelete("cascade"),
  unique("product_thread_messages_thread_id_seq_key").on(t.thread_id, t.seq),
]);

export const productThreads = pgTable("product_threads", {
  id: text().notNull(),
  owner_id: text().notNull(),
  kind: text().notNull(),
  direct_key: text(),
  title: text().notNull(),
  next_seq: integer().notNull().default(sql.raw("1")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  unique("product_threads_direct_key_key").on(t.direct_key),
  check("product_threads_kind_check", sql.raw("((kind = ANY (ARRAY['direct'::text, 'group'::text])))")),
  foreignKey({ name: "product_threads_owner_id_fkey", columns: [t.owner_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_threads_pkey", columns: [t.id] }),
]);

export const productTicketMessages = pgTable("product_ticket_messages", {
  id: text().notNull(),
  ticket_id: text().notNull(),
  author_id: text().notNull(),
  author_role: text().notNull(),
  text: text().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  attachments: jsonb().$type<string[]>().notNull().default(sql.raw("'[]'::jsonb")),
  context: jsonb().$type<Record<string, unknown>>(),
}, t => [
  check("product_ticket_messages_author_role_check", sql.raw("((author_role = ANY (ARRAY['user'::text, 'operator'::text])))")),
  check("product_ticket_messages_context_check", sql.raw("(((context IS NULL) OR ((jsonb_typeof(context) = 'object'::text) AND (length((context)::text) <= 4000))))")),
  primaryKey({ name: "product_ticket_messages_pkey", columns: [t.id] }),
  foreignKey({ name: "product_ticket_messages_ticket_id_fkey", columns: [t.ticket_id], foreignColumns: [productTickets.id] }).onDelete("cascade"),
  index("product_ticket_messages_ticket").using("btree", sql.raw("ticket_id")),
  index("product_ticket_messages_page").using("btree", sql.raw("ticket_id, created_at, id")),
]);

export const productTickets = pgTable("product_tickets", {
  id: text().notNull(),
  account_id: text().notNull(),
  subject: text().notNull(),
  status: text().notNull().default(sql.raw("'open'::text")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  operator_read_at: timestamp({ withTimezone: true, mode: 'date' }),
  review_attempt_id: text(),
}, t => [
  foreignKey({ name: "product_tickets_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "product_tickets_pkey", columns: [t.id] }),
  check("product_tickets_status_check", sql.raw("((status = ANY (ARRAY['open'::text, 'answered'::text, 'closed'::text])))")),
  index("product_tickets_admin_read").using("btree", sql.raw("operator_read_at, created_at, id")),
  index("product_tickets_owner").using("btree", sql.raw("account_id, id")),
]);

export const productUsageEvents = pgTable("product_usage_events", {
  id: text().notNull(),
  account_id: text(),
  tenant_id: text(),
  feature: text().notNull(),
  source: text().notNull(),
  result: text().notNull(),
  duration_ms: integer().notNull(),
  error_code: text().notNull().default(sql.raw("''::text")),
  publication_id: text(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_usage_events_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }).onDelete("set null"),
  check("product_usage_events_duration_ms_check", sql.raw("(((duration_ms >= 0) AND (duration_ms <= 300000)))")),
  check("product_usage_events_error_code_check", sql.raw("((length(error_code) <= 120))")),
  check("product_usage_events_feature_check", sql.raw("((feature = ANY (ARRAY['session_progress'::text, 'session_memory'::text, 'session_save'::text, 'identity_mask'::text, 'speaker_click'::text, 'conversation_turn'::text, 'regenerate'::text, 'background_setting'::text, 'inner_os'::text, 'work_view'::text, 'work_like'::text, 'work_collection'::text, 'work_share'::text])))")),
  primaryKey({ name: "product_usage_events_pkey", columns: [t.id] }),
  check("product_usage_events_result_check", sql.raw("((result = ANY (ARRAY['success'::text, 'failure'::text, 'cancelled'::text])))")),
  check("product_usage_events_source_check", sql.raw("((source = ANY (ARRAY['conversation'::text, 'discovery'::text, 'studio'::text, 'library'::text, 'profile'::text, 'system'::text, 'unknown'::text])))")),
  index("product_usage_events_account").using("btree", sql.raw("account_id, created_at")),
  index("product_usage_events_publication").using("btree", sql.raw("publication_id, created_at")),
  index("product_usage_events_time").using("btree", sql.raw("created_at, feature, result")),
]);

export const productWithdrawals = pgTable("product_withdrawals", {
  id: text().notNull(),
  account_id: text().notNull(),
  amount: int8().notNull(),
  status: text().notNull().default(sql.raw("'pending'::text")),
  mode: text().notNull().default(sql.raw("'sandbox'::text")),
  reason: text().notNull().default(sql.raw("''::text")),
  reviewed_by: text(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  foreignKey({ name: "product_withdrawals_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("product_withdrawals_amount_check", sql.raw("((amount > 0))")),
  check("product_withdrawals_mode_check", sql.raw("((mode = 'sandbox'::text))")),
  primaryKey({ name: "product_withdrawals_pkey", columns: [t.id] }),
  check("product_withdrawals_status_check", sql.raw("((status = ANY (ARRAY['pending'::text, 'completed'::text, 'rejected'::text])))")),
]);

export const profileWatermarks = pgTable("profile_watermarks", {
  conversation_id: text().notNull(),
  covered_through_seq: integer().notNull().default(sql.raw("0")),
}, t => [
  foreignKey({ name: "profile_watermarks_conversation_id_fkey", columns: [t.conversation_id], foreignColumns: [conversations.id] }).onDelete("cascade"),
  primaryKey({ name: "profile_watermarks_pkey", columns: [t.conversation_id] }),
]);

export const providerExecutions = pgTable("provider_executions", {
  account_id: text().notNull(),
  request_id: text().notNull(),
  fingerprint: text().notNull(),
  route_id: text().notNull(),
  configuration_id: text().notNull(),
  reservation: jsonb().$type<Execution['reservation']>().notNull(),
  status: text().notNull(),
  response: jsonb().$type<InferenceResult>(),
  error_code: text(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  observed_usage: jsonb().$type<unknown>(),
  supplier_request_id: text(),
  supplier_response_id: text(),
}, t => [
  foreignKey({ name: "provider_executions_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  primaryKey({ name: "provider_executions_pkey", columns: [t.account_id, t.request_id] }),
  foreignKey({ name: "provider_executions_route_id_fkey", columns: [t.route_id], foreignColumns: [modelRoutes.id] }),
  check("provider_executions_status_check", sql.raw("((status = ANY (ARRAY['prepared'::text, 'submitted'::text, 'completed'::text, 'failed'::text])))")),
  index("provider_executions_supplier_request").using("btree", sql.raw("supplier_request_id")).where(sql.raw("(supplier_request_id IS NOT NULL)")),
]);

export const providerLeases = pgTable("provider_leases", {
  account_id: text().notNull(),
  request_id: text().notNull(),
  provider_id: text().notNull(),
  owner: text().notNull(),
  expires_at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
}, t => [
  foreignKey({ name: "provider_leases_account_id_request_id_fkey", columns: [t.account_id, t.request_id], foreignColumns: [providerExecutions.account_id, providerExecutions.request_id] }).onDelete("cascade"),
  primaryKey({ name: "provider_leases_pkey", columns: [t.account_id, t.request_id] }),
  foreignKey({ name: "provider_leases_provider_id_fkey", columns: [t.provider_id], foreignColumns: [modelProviders.id] }),
  index("provider_leases_capacity").using("btree", sql.raw("provider_id, expires_at")),
]);

export const publicationPushWeights = pgTable("publication_push_weights", {
  publication_id: text().notNull(),
  tenant_id: text().notNull(),
  multiplier_bps: integer().notNull().default(sql.raw("10000")),
  expires_at: timestamp({ withTimezone: true, mode: 'date' }),
  reason: text().notNull().default(sql.raw("''::text")),
  updated_by: text().notNull(),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  check("publication_push_weights_multiplier_bps_check", sql.raw("((multiplier_bps = ANY (ARRAY[10000, 15000, 20000, 25000, 30000])))")),
  primaryKey({ name: "publication_push_weights_pkey", columns: [t.publication_id] }),
  check("publication_push_weights_reason_check", sql.raw("((length(reason) <= 2000))")),
  index("publication_push_weights_tenant").using("btree", sql.raw("tenant_id, updated_at DESC")),
]);

export const registrationInviteActions = pgTable("registration_invite_actions", {
  actor_id: text().notNull(),
  request_id: text().notNull(),
  fingerprint: text().notNull(),
  response: jsonb().$type<InvitationResponse>().notNull(),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: "registration_invite_actions_pkey", columns: [t.actor_id, t.request_id] }),
]);

export const registrationInvites = pgTable("registration_invites", {
  id: int8().generatedAlwaysAsIdentity().notNull(),
  code: text().notNull(),
  app_id: text().notNull(),
  created_by: text().notNull(),
  state: text().notNull().default(sql.raw("'active'::text")),
  used_by: text(),
  used_at: timestamp({ withTimezone: true, mode: 'date' }),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  revision: integer().notNull().default(sql.raw("0")),
  policy_tenant_id: text(),
  share_text: text().notNull().default(sql.raw("'欢迎参加内测 🎉'::text")),
}, t => [
  check("registration_invites_check", sql.raw("(((used_by IS NULL) = (used_at IS NULL)))")),
  unique("registration_invites_code_key").on(t.code),
  primaryKey({ name: "registration_invites_pkey", columns: [t.id] }),
  check("registration_invites_state_check", sql.raw("((state = ANY (ARRAY['active'::text, 'paused'::text, 'deleted'::text])))")),
  foreignKey({ name: "registration_invites_used_by_fkey", columns: [t.used_by], foreignColumns: [accounts.id] }),
  unique("registration_invites_used_by_key").on(t.used_by),
  index("registration_invites_page").using("btree", sql.raw("app_id, id DESC")),
]);

export const sharedWorks = pgTable("shared_works", {
  id: text().notNull(),
  account_id: text().notNull(),
  source_work_id: text(),
  kind: text().notNull(),
  name: text().notNull(),
  content: jsonb().$type<Record<string, unknown>>().notNull(),
  visibility: text().notNull(),
  revision: integer().notNull().default(sql.raw("0")),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).notNull().default(sql.raw("now()")),
  author_name: text(),
  catalog_card: jsonb().$type<unknown>(),
  moderation_status: text().notNull().default(sql.raw("'approved'::text")),
  age_rating: text().notNull().default(sql.raw("'unrated'::text")),
  read_count: int8().notNull().default(sql.raw("0")),
  heat_seed: integer().notNull().default(sql.raw("(100 + (floor((random() * (900)::double precision)))::integer)")),
  published_at: timestamp({ withTimezone: true, mode: 'date' }),
}, t => [
  foreignKey({ name: "shared_works_account_id_fkey", columns: [t.account_id], foreignColumns: [accounts.id] }),
  check("shared_works_kind_check", sql.raw("((kind = ANY (ARRAY['character'::text, 'story'::text])))")),
  primaryKey({ name: "shared_works_pkey", columns: [t.id] }),
  check("shared_works_read_count_check", sql.raw("((read_count >= 0))")),
  check("shared_works_visibility_check", sql.raw("((visibility = ANY (ARRAY['private'::text, 'unlisted'::text, 'public'::text])))")),
  index("shared_works_listing").using("btree", sql.raw("visibility, id")),
  index("shared_works_owner").using("btree", sql.raw("account_id, id")),
]);

// Sequences belong to the original SQL baseline; values remain pg strings.
export const billingEntriesidseq = billing.sequence("entries_id_seq", {"startWith": "1", "minValue": "1", "maxValue": "9223372036854775807", "increment": "1", "cycle": false, "cache": "1"});
export const generationEventsSeqSeq = pgSequence("generation_events_seq_seq", {"startWith": "1", "minValue": "1", "maxValue": "9223372036854775807", "increment": "1", "cycle": false, "cache": "1"});
export const productEventsSeqSeq = pgSequence("product_events_seq_seq", {"startWith": "1", "minValue": "1", "maxValue": "9223372036854775807", "increment": "1", "cycle": false, "cache": "1"});
export const registrationInvitesIdSeq = pgSequence("registration_invites_id_seq", {"startWith": "1", "minValue": "1", "maxValue": "9223372036854775807", "increment": "1", "cycle": false, "cache": "1"});

export const allTables = {
  billingEntries,
  billingExecutions,
  billingPrices,
  billingWallets,
  accountActivity,
  accountActivityDays,
  accountActivityVisits,
  accountProfiles,
  accountTokens,
  accounts,
  assetReferences,
  assets,
  authIdentities,
  browserSessions,
  businessActionLedger,
  capabilityPolicies,
  conversationMemories,
  conversationReads,
  conversationSaves,
  conversationShares,
  conversationStates,
  conversationSummaries,
  conversations,
  dashboardOnlineSnapshots,
  dashboardPresence,
  dashboardWeightAudits,
  emailAccounts,
  emailAuthLimits,
  emailChallenges,
  generationEvents,
  generationJobs,
  generationSteps,
  idempotency,
  legacyAssets,
  messageCandidates,
  messages,
  migrationImports,
  migrationSnapshots,
  modelProviders,
  modelRoutes,
  personalWorks,
  personas,
  productActivities,
  productAdminRequests,
  productAlbums,
  productCatalog,
  productCdk,
  productCdkClaims,
  productCheckins,
  productCollections,
  productComments,
  productCreators,
  productEarnings,
  productEntitlements,
  productEventReceipts,
  productEvents,
  productHistory,
  productInvitePolicies,
  productInvites,
  productLikeNotifications,
  productLikes,
  productMigrations,
  productOperations,
  productOrders,
  productParticipations,
  productPosts,
  productReadReceipts,
  productRelations,
  productReports,
  productReviews,
  productSafety,
  productThreadMembers,
  productThreadMessages,
  productThreads,
  productTicketMessages,
  productTickets,
  productUsageEvents,
  productWithdrawals,
  profileWatermarks,
  providerExecutions,
  providerLeases,
  publicationPushWeights,
  registrationInviteActions,
  registrationInvites,
  sharedWorks,
};
