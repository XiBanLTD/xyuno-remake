// Expected changes to original tables after version 1. Keep the adoption catalog immutable.
const nullable = {
  accounts: ['upstream_user_id'],
  browser_sessions: ['credential'],
  email_accounts: ['credential', 'allocation_subject'],
};
const column = (name, type, extra = {}) => ({name, type, not_null: false, default: null, identity: '', ...extra});
const addedColumns = {
  provider_executions: [column('observed_usage', 'jsonb'), column('supplier_request_id', 'text'), column('supplier_response_id', 'text')],
  registration_invites: [column('policy_tenant_id', 'text'), column('share_text', 'text', {not_null: true, default: "'欢迎参加内测 🎉'::text"})],
  product_cdk: [column('created_by', 'text'), column('batch_id', 'text'), column('revoked_at', 'timestamp with time zone'), column('revoked_by', 'text')],
  product_tickets: [column('review_attempt_id', 'text')],
  product_comments: [column('parent_id', 'text')],
  product_ticket_messages: [column('context', 'jsonb')],
  product_reports: [column('target_revision', 'integer'), column('target_review_id', 'text'), column('conclusion', 'text'), column('disposition', 'text')],
};
const check = (name, definition) => ({name, kind: 'c', definition, deferrable: false, deferred: false});
const addedIndex = (name, table, keys, where = '') => ({name, definition:
  `CREATE INDEX ${name} ON inventory.${table} USING btree (${keys})${where}`, primary:false, unique:false});
// product v16: per-account and per-conversation list indexes (PG3), including the core-owned tables.
const listingIndexes = {
  personas: [addedIndex('personas_owner', 'personas', 'account_id, id')],
  shared_works: [addedIndex('shared_works_owner', 'shared_works', 'account_id, id')],
  conversation_memories: [addedIndex('conversation_memories_conversation', 'conversation_memories', 'conversation_id, id')],
  conversation_saves: [addedIndex('conversation_saves_conversation', 'conversation_saves', 'conversation_id, created_at DESC, id DESC')],
  product_albums: [addedIndex('product_albums_owner', 'product_albums', 'account_id, id')],
  product_collections: [
    addedIndex('product_collections_album', 'product_collections', 'account_id, album_id'),
    // product v18: the album_id foreign key (ON DELETE SET NULL) lookup.
    addedIndex('product_collections_album_id', 'product_collections', 'album_id'),
    addedIndex('product_collections_owner', 'product_collections', 'account_id, id'),
  ],
  product_orders: [addedIndex('product_orders_owner', 'product_orders', 'account_id, id'),
    addedIndex('product_orders_payment_owner', 'product_orders', 'account_id, product_id', " WHERE (payment_mode <> 'sandbox'::text)")],
  product_tickets: [addedIndex('product_tickets_owner', 'product_tickets', 'account_id, id')],
  // product v23: replies and the newest-first comment page.
  product_comments: [addedIndex('product_comment_parent', 'product_comments', 'parent_id', ' WHERE (parent_id IS NOT NULL)'),
    addedIndex('product_comments_timeline', 'product_comments', 'target_type, target_id, created_at DESC, id DESC')],
  product_reports: [addedIndex('product_reports_owner', 'product_reports', 'account_id, id')],
  product_thread_members: [addedIndex('product_thread_members_account', 'product_thread_members', 'account_id')],
  product_invites: [addedIndex('product_invites_inviter', 'product_invites', 'inviter_id')],
  product_ticket_messages: [
    addedIndex('product_ticket_messages_ticket', 'product_ticket_messages', 'ticket_id'),
    addedIndex('product_ticket_messages_page', 'product_ticket_messages', 'ticket_id, created_at, id'),
  ],
  // product v17 (PG6): support event polling.
  // product v19 (PG13): cursor pagination of growing collections.
  message_candidates: [addedIndex('message_candidates_page', 'message_candidates', 'conversation_id, created_at, id')],
  conversation_shares: [addedIndex('conversation_shares_page', 'conversation_shares', 'account_id, conversation_id, created_at DESC, id DESC')],
  account_profiles: [addedIndex('account_profiles_owner', 'account_profiles', 'account_id, id')],
  product_events: [addedIndex('product_events_support_seq', 'product_events', 'seq', " WHERE (kind = ANY (ARRAY['support_ticket_changed'::text, 'support_reply'::text]))"),
    // product v26: one system notice per batch and account.
    {name: 'notice_recipient', definition: "CREATE UNIQUE INDEX notice_recipient ON inventory.product_events USING btree (resource_id, account_id) WHERE (kind = 'system_notice'::text)", primary: false, unique: true}],
};
const cdkIndexes = {
  product_cdk: [
    addedIndex('product_cdk_batch_idx', 'product_cdk', 'batch_id', ' WHERE (batch_id IS NOT NULL)'),
    addedIndex('product_cdk_created_idx', 'product_cdk', 'created_at DESC, id DESC'),
    addedIndex('product_cdk_tenant_created_idx', 'product_cdk', 'tenant_id, created_at DESC, id DESC'),
  ],
  product_cdk_claims: [
    addedIndex('product_cdk_claims_created_idx', 'product_cdk_claims', 'code_id, created_at DESC, account_id DESC'),
  ],
};
// product v22: real payment modes widen the original sandbox-only check.
const paymentModeCheck = check('product_orders_payment_mode_v34', "CHECK ((payment_mode = ANY (ARRAY['sandbox'::text, 'wechat'::text, 'alipay'::text, 'apple'::text])))");
const addedChecks = {
  email_accounts: [check('email_allocation_pair', 'CHECK (((credential IS NULL) = (allocation_subject IS NULL)))')],
  product_ticket_messages: [check('product_ticket_messages_context_check', "CHECK (((context IS NULL) OR ((jsonb_typeof(context) = 'object'::text) AND (length((context)::text) <= 4000))))")],
  product_comments: [{name: 'product_comments_parent_id_fkey', kind: 'f', definition: 'FOREIGN KEY (parent_id) REFERENCES product_comments(id)', deferrable: false, deferred: false}],
  product_reports: [
    check('product_reports_conclusion_check', "CHECK ((conclusion = ANY (ARRAY['upheld'::text, 'dismissed'::text])))"),
    check('product_reports_disposition_check', "CHECK ((disposition = ANY (ARRAY['none'::text, 'hide'::text, 'suspend'::text, 'hide_suspend'::text, 'reject_review'::text])))"),
  ],
};
const archiveDomains = {product_reviews:'review', product_creators:'creator', product_reports:'report', product_participations:'participation', product_withdrawals:'withdrawal'};
const erasureTargets = {product_posts:'post', product_comments:'comment'};
const measurementColumns = {
  personal_works:'account_id, content, id, kind, name', shared_works:'account_id, content, id, kind, moderation_status, name, visibility',
  product_reviews:'account_id, id, snapshot, status', conversations:'account_id, appearance, chat_options, id, kind, persona_snapshot, player_defaults, title, work_snapshot',
  messages:'active, content, conversation_id, id, role, state_snapshot', message_candidates:'content, conversation_id, id, state_snapshot',
  conversation_memories:'conversation_id, enabled, id, origin, text', conversation_summaries:'conversation_id, text',
  conversation_states:'conversation_id, data, invalidated', conversation_saves:'conversation_id, id, name, snapshot',
  conversation_shares:'account_id, active, id, messages, title', account_profiles:'account_id, category, fact, id, status',
};
const byName = (a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

export function migratedTable(table) {
  // billing v5: ledger listing order (tenant_id, user_id, id).
  if (table.schema === 'billing' && table.name === 'entries') return {...table, indexes:[...table.indexes, {name:'entries_user_page', definition:
    'CREATE INDEX entries_user_page ON billing.entries USING btree (tenant_id, user_id, id)', primary:false, unique:false}].sort(byName)};
  if (table.schema !== 'inventory') return table;
  const columns = table.columns.map(c => nullable[table.name]?.includes(c.name) ? {...c, not_null:false} : c);
  const triggers = [...table.triggers];
  const indexes = [...table.indexes, ...(cdkIndexes[table.name] ?? []), ...(listingIndexes[table.name] ?? [])];
  if (table.name === 'product_reviews') indexes.push({name:'product_approved_publication_review', definition:
    "CREATE INDEX product_approved_publication_review ON inventory.product_reviews USING btree (publication_id, decided_at) WHERE (status = 'approved'::text)", primary:false, unique:false});
  if (table.name === 'product_likes') indexes.push({name:'product_likes_target_cover', definition:
    'CREATE INDEX product_likes_target_cover ON inventory.product_likes USING btree (target_type, target_id) INCLUDE (like_count)', primary:false, unique:false});
  if (measurementColumns[table.name]) triggers.push({name:'content_statistics_sync', definition:
    `CREATE TRIGGER content_statistics_sync AFTER INSERT OR DELETE OR UPDATE OF ${measurementColumns[table.name]} ON inventory.${table.name} FOR EACH ROW EXECUTE FUNCTION sync_statistics_${table.name}()`});
  if (table.name === 'accounts') triggers.push({name:'client_reporting_accounts', definition:'CREATE TRIGGER client_reporting_accounts AFTER INSERT OR UPDATE ON inventory.accounts FOR EACH ROW EXECUTE FUNCTION client_reporting_invalidate()'});
  if (table.name === 'email_accounts') triggers.push({name:'client_reporting_email', definition:'CREATE TRIGGER client_reporting_email AFTER INSERT OR DELETE OR UPDATE ON inventory.email_accounts FOR EACH ROW EXECUTE FUNCTION client_reporting_invalidate()'});
  if (table.name === 'assets') triggers.push({name:'register_ready_content_asset', definition:'CREATE TRIGGER register_ready_content_asset AFTER INSERT OR UPDATE OF status, account_id ON inventory.assets FOR EACH ROW EXECUTE FUNCTION register_ready_content_asset()'});
  // product v28: the author of a billed turn is frozen when its task is created (batch 5).
  if (table.name === 'generation_jobs') triggers.push(
    {name:'creator_turn_done', definition:"CREATE TRIGGER creator_turn_done AFTER UPDATE OF status ON inventory.generation_jobs FOR EACH ROW WHEN (((new.status = 'completed'::text) AND (old.status IS DISTINCT FROM 'completed'::text) AND (new.kind = ANY (ARRAY['turn'::text, 'candidate'::text, 'memory'::text])))) EXECUTE FUNCTION creator_turn_done()"},
    {name:'creator_turn_source', definition:"CREATE TRIGGER creator_turn_source AFTER INSERT ON inventory.generation_jobs FOR EACH ROW WHEN (((new.kind = ANY (ARRAY['turn'::text, 'candidate'::text, 'memory'::text])) AND (new.conversation_id IS NOT NULL))) EXECUTE FUNCTION creator_turn_source()"});
  if (table.name === 'provider_executions') indexes.push({name:'provider_executions_supplier_request',definition:'CREATE INDEX provider_executions_supplier_request ON inventory.provider_executions USING btree (supplier_request_id) WHERE (supplier_request_id IS NOT NULL)',primary:false,unique:false});
  const domain = archiveDomains[table.name];
  if (domain) {
    const name = 'archive_' + table.name.slice('product_'.length);
    triggers.push({name, definition: `CREATE TRIGGER ${name} AFTER INSERT OR DELETE OR UPDATE ON inventory.${table.name} FOR EACH ROW EXECUTE FUNCTION capture_case_archive('${domain}')`});
  }
  const target = erasureTargets[table.name];
  if (target) {
    const name = 'archive_' + target + '_erasure';
    triggers.push({name, definition: `CREATE TRIGGER ${name} AFTER UPDATE OF text ON inventory.${table.name} FOR EACH ROW WHEN (((old.text <> ''::text) AND (new.status = 'deleted'::text) AND (new.text = ''::text))) EXECUTE FUNCTION redact_archived_report_target('${target}')`});
  }
  if (table.name === 'product_reports') {
    triggers.push({name:'bind_reported_publication', definition:"CREATE TRIGGER bind_reported_publication BEFORE INSERT ON inventory.product_reports FOR EACH ROW WHEN ((new.target_type = 'publication'::text)) EXECUTE FUNCTION bind_reported_publication()"});
  }
  const constraints = table.name === 'product_orders'
    ? [...table.constraints.filter(c => c.name !== 'product_orders_payment_mode_check'), paymentModeCheck]
    : [...table.constraints, ...(addedChecks[table.name] ?? [])];
  return {...table, columns:[...columns, ...(addedColumns[table.name] ?? [])],
    indexes:indexes.sort(byName), constraints:constraints.sort(byName), triggers:triggers.sort(byName)};
}
