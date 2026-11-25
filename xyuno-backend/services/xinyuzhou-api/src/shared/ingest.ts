/** Wire contract for the account summary a Client server posts to Admin. Shared by both ends. */
export const accountSummaryType = 'account.summary';
export const accountSummaryFields = ['tenant_id', 'upstream_user_id', 'display_name', 'status', 'registration_source', 'created_at', 'last_login_at'] as const;
export type AccountSummaryField = typeof accountSummaryFields[number];
export const ingestBatchLimit = 500;
const textLimits: Record<Exclude<AccountSummaryField, 'created_at' | 'last_login_at'>, number> = {
    tenant_id: 160, upstream_user_id: 160, display_name: 200, status: 40, registration_source: 40,
};
/** Only the account ID is required. A field that is present replaces the stored value (null clears it); an absent field is left unchanged. */
export interface AccountSummaryChange {
    account_id: string;
    revision: bigint | null;
    deleted: boolean;
    values: Partial<Record<AccountSummaryField, string | null>>;
}
export type ParsedSummary = { ok: true; value: AccountSummaryChange } | { ok: false; reason: string; field?: string };
const bad = (reason: string, field?: string): ParsedSummary => ({ ok: false, reason, ...(field ? { field } : {}) });
const clean = (value: string) => !value.includes('\0');
export function parseAccountSummary(item: unknown): ParsedSummary {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return bad('invalid_item');
    const v = item as Record<string, unknown>;
    for (const key of Object.keys(v))
        if (!['type', 'schema_version', 'entity_id', 'revision', 'deleted', 'data'].includes(key)) return bad('invalid_field', key);
    if (v.type !== accountSummaryType) return bad('unsupported_type', 'type');
    if (v.schema_version !== undefined && v.schema_version !== null && v.schema_version !== 1) return bad('unsupported_schema', 'schema_version');
    if (typeof v.entity_id !== 'string' || !v.entity_id.trim() || v.entity_id.length > 160 || !clean(v.entity_id)) return bad('invalid_field', 'entity_id');
    let revision: bigint | null = null;
    if (v.revision !== undefined && v.revision !== null) {
        const raw = typeof v.revision === 'number' ? (Number.isSafeInteger(v.revision) ? String(v.revision) : '') :
            typeof v.revision === 'string' ? v.revision : '';
        if (!/^(0|[1-9]\d{0,18})$/.test(raw) || BigInt(raw) > 9223372036854775807n) return bad('invalid_field', 'revision');
        revision = BigInt(raw);
    }
    if (v.deleted !== undefined && v.deleted !== null && typeof v.deleted !== 'boolean') return bad('invalid_field', 'deleted');
    const data = v.data ?? {};
    if (typeof data !== 'object' || Array.isArray(data)) return bad('invalid_field', 'data');
    const values: AccountSummaryChange['values'] = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
        if (!(accountSummaryFields as readonly string[]).includes(key)) return bad('invalid_field', 'data.' + key);
        const field = key as AccountSummaryField;
        if (value === null || value === undefined || value === '') { values[field] = null; continue; }
        if (typeof value !== 'string' || !clean(value)) return bad('invalid_field', 'data.' + key);
        if (field === 'created_at' || field === 'last_login_at') {
            const time = Date.parse(value);
            if (!Number.isFinite(time)) return bad('invalid_field', 'data.' + key);
            values[field] = new Date(time).toISOString();
        } else {
            if (value.length > textLimits[field]) return bad('invalid_field', 'data.' + key);
            values[field] = value;
        }
    }
    return { ok: true, value: { account_id: v.entity_id, revision, deleted: v.deleted === true, values } };
}
