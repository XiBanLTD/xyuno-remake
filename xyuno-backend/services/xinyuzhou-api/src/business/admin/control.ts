import { randomUUID } from 'node:crypto';
import { fields, requireValue, revision, text } from '../rules.js';
import { fingerprint } from '../idempotency/mutation.js';
import type { ActionDetails, CapabilityPolicy, CapabilityWrite, ControlAccount, ControlActor, ControlRepository, ControlTask, ControlUnitOfWork, PublicCapability } from '../ports/admin-control.js';
export const DEFAULTS = new Map([
    ['work.create', 'enabled'], ['conversation.turn', 'enabled'], ['conversation.summary', 'enabled'], ['conversation.close', 'enabled'],
    ['conversation.candidate', 'enabled'], ['conversation.resay', 'enabled'], ['conversation.rollback', 'enabled'], ['conversation.inner_os', 'enabled'],
    ['api.chat.completions', 'enabled'], ['assist.polish', 'enabled'], ['assist.reply-hints', 'enabled'], ['assist.character-draft', 'enabled'], ['assist.status-preview', 'enabled'],
]);
const STATES = ['enabled', 'sandbox', 'deferred', 'internal'];
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
export const publicTaskStatus = (value: string): string => ({ pending: 'queued', running: 'running', unknown: 'unknown', completed: 'completed', failed: 'failed', cancelled: 'cancelled', expired: 'expired' }[value] || 'unknown');
const actionForKind = (kind: string) => !kind ? null : ['polish', 'character-draft', 'reply-hints', 'status-preview'].includes(kind) ? `assist.${kind}` : ({ turn: 'conversation.turn', summary: 'conversation.summary', close: 'conversation.close', candidate: 'conversation.candidate', resay: 'conversation.resay', rollback: 'conversation.rollback' }[kind] || `conversation.${kind}`);
function listOrder(value: string | null, fields: string[]) {
    if (value === null) return undefined;
    const [field, direction, ...extra] = value.split(':');
    requireValue(!extra.length && fields.includes(field) && (direction === 'asc' || direction === 'desc'), 'invalid_sort', '排序字段或方向无效。');
    return { field, direction: direction as 'asc'|'desc' };
}
export function taskView(row: ControlTask) {
    const state = publicTaskStatus(row.status);
    return { id: row.id, task_id: row.id, conversation_id: row.conversation_id, status: row.status, task_status: state, action: row.action || actionForKind(row.kind), phase: row.phase || null, action_id: row.action_id || null, request_id: row.request_id, result: row.result, error: row.error, next_poll_ms: state === 'queued' ? 2000 : state === 'running' ? 1000 : null };
}
export function adminTenant(actor: ControlActor, requested: unknown): string | null {
    if (actor.role === 'superadmin')
        return (requested || null) as string | null;
    requireValue(typeof actor.tenant_id === 'string' && actor.tenant_id, 'tenant_required', '运营账号缺少租户范围。', 'forbidden');
    requireValue(!requested || requested === actor.tenant_id, 'permission_denied', '不能操作其他代理商的能力配置。', 'forbidden');
    return actor.tenant_id;
}
export function publicCapability(row: CapabilityPolicy | undefined, fallback: {
    capability_id: string;
    enabled: boolean;
    state: string;
}): PublicCapability {
    const source = row || fallback;
    return { id: row?.id || null, capability_id: source.capability_id, enabled: source.enabled === true, state: source.state, tenant_id: row?.tenant_id || null, app_id: row?.app_id || null, configuration_id: row?.configuration_id || null, revision: row?.revision || 0, updated_at: row?.updated_at || null };
}
export async function recordAction(repository: ControlRepository, details: ActionDetails) {
    const actionId = details.action_id || id('action');
    return repository.recordAction({ id: id('ledger'), action_id: actionId, action: details.action || 'unknown', capability_id: details.capability_id || null, actor_id: details.actor_id || null, actor_role: details.actor_role || null, account_id: details.account_id || null, tenant_id: details.tenant_id || null, app_id: details.app_id || null, api_path: details.api_path || null, source: details.source || 'backend', task_id: details.task_id || null, request_id: details.request_id || null, provider: details.provider || null, status: details.status || 'accepted', result: JSON.stringify(details.result || {}), metadata: JSON.stringify(details.metadata || {}) });
}
export async function updateAction(repository: ControlRepository, taskId: string, status: string, result: unknown = {}, error: unknown = null) {
    await repository.updateTaskActions(taskId, publicTaskStatus(status), JSON.stringify(result || {}), JSON.stringify(error ? { error } : {}));
}
export async function updateActionById(repository: ControlRepository, actionId: string, status: string, result: unknown = {}, error: unknown = null) {
    await repository.updateNamedAction(actionId, publicTaskStatus(status), JSON.stringify(result || {}), JSON.stringify(error ? { error } : {}));
}
export class ControlService {
    private migration: Promise<void> | null = null;
    constructor(private readonly unit: ControlUnitOfWork) { }
    async migrate() { if (!this.migration)
        this.migration = this.unit.migrate().catch(error => { this.migration = null; throw error; }); await this.migration; }
    async effective(account: ControlAccount, capability: string, configuration = '', appId = account.applicationId || '', repository = this.unit.repository) {
        const row = (await repository.effective(capability, account.tenant_id, appId, configuration))[0];
        return publicCapability(row, { capability_id: capability, enabled: DEFAULTS.get(capability) === 'enabled', state: DEFAULTS.get(capability) || 'deferred' });
    }
    async require(account: ControlAccount, capability: string, configuration = '', appId = account.applicationId || '', repository = this.unit.repository) {
        const result = await this.effective(account, capability, configuration, appId, repository);
        // The old helper ignored its sixth argument; retain the old error payload.
        requireValue(result.enabled && result.state !== 'deferred' && result.state !== 'internal', 'capability_disabled', '该功能当前未开放。', 'forbidden');
        return result;
    }
    async forAccount(account: ControlAccount, configuration = '', appId = account.applicationId || '') {
        const rows = await Promise.all([...DEFAULTS.keys()].map(capability => this.effective(account, capability, configuration, appId)));
        return Object.fromEntries(rows.map(row => [row.capability_id, row]));
    }
    async listPolicies(tenant: string | null) { return { items: (await this.unit.repository.listPolicies(tenant)).map(row => publicCapability(row, row)), defaults: Object.fromEntries(DEFAULTS) }; }
    async saveCapability(command: CapabilityWrite) {
        const { actor, tenant, body, requestId, operation } = command;
        fields(body, ['capability_id', 'tenant_id', 'app_id', 'configuration_id', 'state', 'enabled', 'revision']);
        const { method, path } = command.requestIdentity;
        const requestHash = fingerprint({ method, path, body, tenant });
        return this.unit.transaction(async (repository) => {
            await repository.lockPolicyWrites();
            const actionId = `admin:${actor.id}:${requestId}`;
            const replay = await repository.findReplay(actionId);
            if (replay) {
                requireValue(replay.metadata?.fingerprint === requestHash, 'idempotency_conflict', '同一请求 ID 已用于不同内容或旧记录无法校验，请刷新后重试。', 'conflict');
                return replay.result;
            }
            const existing = command.id ? await repository.lockPolicy(command.id) : undefined;
            if (command.id) {
                requireValue(existing && (actor.role === 'superadmin' || existing.tenant_id === actor.tenant_id), 'not_found', '能力配置不存在。', 'missing');
                revision(body, existing.revision);
            }
            const capability = text(body.capability_id || existing?.capability_id, 'capability_id', 120, true);
            requireValue(/^[a-z][a-z0-9_.-]{1,119}$/.test(capability), 'invalid_capability', '能力标识无效。');
            const scopedTenant = adminTenant(actor, Object.hasOwn(body, 'tenant_id') ? body.tenant_id : existing?.tenant_id ?? tenant);
            const app = Object.hasOwn(body, 'app_id') ? body.app_id : existing?.app_id ?? null;
            const configuration = Object.hasOwn(body, 'configuration_id') ? body.configuration_id : existing?.configuration_id ?? null;
            if (app !== null)
                text(app, 'app_id', 160, true);
            if (configuration !== null)
                text(configuration, 'configuration_id', 160, true);
            const state = body.state ?? existing?.state ?? 'enabled';
            requireValue(typeof state === 'string' && STATES.includes(state), 'invalid_state', '能力状态无效。');
            const enabled = body.enabled ?? existing?.enabled ?? true;
            requireValue(typeof enabled === 'boolean', 'invalid_field', 'enabled 必须是布尔值。');
            // These have passed text validation in the same order as the old implementation.
            const appId = app as string | null, configurationId = configuration as string | null;
            const key = [capability, scopedTenant || '', appId || '', configurationId || ''].join('|');
            const duplicate = await repository.findScope(key);
            requireValue(!duplicate || duplicate.id === existing?.id, 'capability_scope_conflict', '该范围已有能力配置，请刷新后修改原配置。', 'conflict');
            const row = await repository.savePolicy({ id: existing?.id || id('capability'), capability, scopeKey: key, tenant: scopedTenant, app: appId, configuration: configurationId, state, enabled, actor: actor.id }, !!existing);
            const result = publicCapability(row, row);
            await recordAction(repository, { action_id: actionId, action: method + ' /admin/v1/capabilities', capability_id: capability, actor_id: actor.id, actor_role: actor.role, tenant_id: scopedTenant || '*', api_path: path, source: 'admin', status: 'completed', result, metadata: { fingerprint: requestHash } });
            return result;
        });
    }
    async listTasks(tenant: string | null, status: string, limit: number, offset?: number, sort: string | null = null, statuses?: string, kinds?: string, withOptions = false) {
        const rows = await this.unit.repository.listTasks(tenant, status, limit + 1, offset, listOrder(sort, ['id','kind','task_status','created_at']), statuses, kinds);
        return {
            ...(withOptions && { kinds: await this.unit.repository.taskKinds(tenant) }),
            ...(offset !== undefined && { offset, total: rows[0]?.total ?? (offset === 0 ? 0 : undefined) }),
            items: rows.slice(0, limit).map(row => ({
                ...taskView(row), internal_status: row.status, kind: row.kind, account_id: row.account_id,
                tenant_id: row.tenant_id, attempts: row.attempts, created_at: row.created_at, updated_at: row.updated_at,
            })),
            next_cursor: rows.length > limit ? rows[limit - 1].id : null,
        };
    }
    async listActions(tenant: string | null, action: string, limit: number, offset?: number, sort: string | null = null, statuses?: string) {
        const rows = await this.unit.repository.listActions(tenant, action, limit + 1, offset, listOrder(sort, ['action_id','action','status','created_at']), statuses);
        return {
            ...(offset !== undefined && { offset, total: rows[0]?.total ?? (offset === 0 ? 0 : undefined) }),
            items: rows.slice(0, limit).map(({ total, ...row }) => row),
            next_cursor: rows.length > limit ? rows[limit - 1].id : null,
        };
    }
}
