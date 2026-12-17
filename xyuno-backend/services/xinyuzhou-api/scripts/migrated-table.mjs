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
  product_reports: [column('target_revision', 'integer'), column('target_review_id', 'text'), column('conclusion', 'text'), column('disposition', 'text')],
};
const check = (name, definition) => ({name, kind: 'c', definition, deferrable: false, deferred: false});
const cdkIndex = (name, table, keys, where = '') => ({name, definition:
  `CREATE INDEX ${name} ON inventory.${table} USING btree (${keys})${where}`, primary:false, unique:false});
const cdkIndexes = {
  product_cdk: [
    cdkIndex('product_cdk_batch_idx', 'product_cdk', 'batch_id', ' WHERE (batch_id IS NOT NULL)'),
    cdkIndex('product_cdk_created_idx', 'product_cdk', 'created_at DESC, id DESC'),
    cdkIndex('product_cdk_tenant_created_idx', 'product_cdk', 'tenant_id, created_at DESC, id DESC'),
  ],
  product_cdk_claims: [
    cdkIndex('product_cdk_claims_created_idx', 'product_cdk_claims', 'code_id, created_at DESC, account_id DESC'),
  ],
};
const addedChecks = {
  email_accounts: [check('email_allocation_pair', 'CHECK (((credential IS NULL) = (allocation_subject IS NULL)))')],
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
  if (table.schema !== 'inventory') return table;
  const columns = table.columns.map(c => nullable[table.name]?.includes(c.name) ? {...c, not_null:false} : c);
  const triggers = [...table.triggers];
  const indexes = [...table.indexes, ...(cdkIndexes[table.name] ?? [])];
  if (table.name === 'product_reviews') indexes.push({name:'product_approved_publication_review', definition:
    "CREATE INDEX product_approved_publication_review ON inventory.product_reviews USING btree (publication_id, decided_at) WHERE (status = 'approved'::text)", primary:false, unique:false});
  if (table.name === 'product_likes') indexes.push({name:'product_likes_target_cover', definition:
    'CREATE INDEX product_likes_target_cover ON inventory.product_likes USING btree (target_type, target_id) INCLUDE (like_count)', primary:false, unique:false});
  if (measurementColumns[table.name]) triggers.push({name:'content_statistics_sync', definition:
    `CREATE TRIGGER content_statistics_sync AFTER INSERT OR DELETE OR UPDATE OF ${measurementColumns[table.name]} ON inventory.${table.name} FOR EACH ROW EXECUTE FUNCTION sync_statistics_${table.name}()`});
  if (table.name === 'accounts') triggers.push({name:'client_reporting_accounts', definition:'CREATE TRIGGER client_reporting_accounts AFTER INSERT OR UPDATE ON inventory.accounts FOR EACH ROW EXECUTE FUNCTION client_reporting_invalidate()'});
  if (table.name === 'email_accounts') triggers.push({name:'client_reporting_email', definition:'CREATE TRIGGER client_reporting_email AFTER INSERT OR DELETE OR UPDATE ON inventory.email_accounts FOR EACH ROW EXECUTE FUNCTION client_reporting_invalidate()'});
  if (table.name === 'assets') triggers.push({name:'register_ready_content_asset', definition:'CREATE TRIGGER register_ready_content_asset AFTER INSERT OR UPDATE OF status, account_id ON inventory.assets FOR EACH ROW EXECUTE FUNCTION register_ready_content_asset()'});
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
  return {...table, columns:[...columns, ...(addedColumns[table.name] ?? [])],
    indexes:indexes.sort(byName), constraints:[...table.constraints, ...(addedChecks[table.name] ?? [])].sort(byName), triggers:triggers.sort(byName)};
}
