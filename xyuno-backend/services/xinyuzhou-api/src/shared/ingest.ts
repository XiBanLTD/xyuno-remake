/** Wire contract for the account data a Client server posts to Admin. Shared by both ends. */
export const accountSummaryType = 'account.summary';
export const accountStatsType = 'account.stats';
export const ingestBatchLimit = 500;
type Kind = 'text' | 'time' | 'bool' | 'int';
/** Fields of `account.summary.data`. `required` ones must be present and non-empty on every post that does not delete the account. */
export const accountSummarySpec = {
    tenant_id: { kind: 'text', max: 160, required: true },
    status: { kind: 'text', max: 40, required: true },
    created_at: { kind: 'time', required: true },
    upstream_user_id: { kind: 'text', max: 160 },
    display_name: { kind: 'text', max: 200 },
    registration_source: { kind: 'text', max: 40 },
    xiaohongshu_id: { kind: 'text', max: 40 },
    suspension_reason: { kind: 'text', max: 500 },
    email: { kind: 'text', max: 320 },
    phone: { kind: 'text', max: 40 },
    last_login_at: { kind: 'time' },
    is_beta: { kind: 'bool' },
    account_revision: { kind: 'int' },
} as const satisfies Record<string, { kind: Kind; max?: number; required?: true }>;
export type AccountSummaryField = keyof typeof accountSummarySpec;
export const accountSummaryFields = Object.keys(accountSummarySpec) as AccountSummaryField[];
export type SummaryValue = string | boolean | number | null;
/** A field that is present replaces the stored value (null clears it); an absent field is left unchanged. */
export interface AccountSummaryChange {
    account_id: string;
    revision: bigint | null;
    deleted: boolean;
    values: Partial<Record<AccountSummaryField, SummaryValue>>;
}
export const accountStatsFields = ['online_ms', 'last_active_at', 'used_data_bytes'] as const;
export type AccountStatsField = typeof accountStatsFields[number];
/** Statistics are replaced field by field; a null means unknown, never zero. */
export interface AccountStatsChange {
    account_id: string;
    revision: bigint;
    values: Partial<Record<AccountStatsField, string | null>>;
}
export type ParsedEntity =
    | { ok: true; type: typeof accountSummaryType; value: AccountSummaryChange }
    | { ok: true; type: typeof accountStatsType; value: AccountStatsChange }
    | { ok: false; reason: string; field?: string };
const bad = (reason: string, field?: string): { ok: false; reason: string; field?: string } => ({ ok: false, reason, ...(field ? { field } : {}) });
const clean = (value: string) => !value.includes('\0');
const decimal = /^(0|[1-9]\d{0,18})$/;
const maxBigint = 9223372036854775807n;
function bigint(value: unknown): bigint | undefined {
    const raw = typeof value === 'number' ? (Number.isSafeInteger(value) ? String(value) : '') : typeof value === 'string' ? value : '';
    return decimal.test(raw) && BigInt(raw) <= maxBigint ? BigInt(raw) : undefined;
}
function envelope(item: unknown, allowed: readonly string[]): { ok: true; v: Record<string, unknown> } | ReturnType<typeof bad> {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return bad('invalid_item');
    const v = item as Record<string, unknown>;
    for (const key of Object.keys(v)) if (!allowed.includes(key)) return bad('invalid_field', key);
    if (v.schema_version !== undefined && v.schema_version !== null && v.schema_version !== 1) return bad('unsupported_schema', 'schema_version');
    if (typeof v.entity_id !== 'string' || !v.entity_id.trim() || v.entity_id.length > 160 || !clean(v.entity_id)) return bad('invalid_field', 'entity_id');
    return { ok: true, v };
}
function dataOf(v: Record<string, unknown>) {
    const data = v.data ?? {};
    return typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
}
function parseSummary(item: unknown): ParsedEntity {
    const checked = envelope(item, ['type', 'schema_version', 'entity_id', 'revision', 'deleted', 'data']);
    if (!checked.ok) return checked;
    const v = checked.v;
    let revision: bigint | null = null;
    if (v.revision !== undefined && v.revision !== null) {
        const parsed = bigint(v.revision);
        if (parsed === undefined) return bad('invalid_field', 'revision');
        revision = parsed;
    }
    if (v.deleted !== undefined && v.deleted !== null && typeof v.deleted !== 'boolean') return bad('invalid_field', 'deleted');
    const data = dataOf(v);
    if (!data) return bad('invalid_field', 'data');
    const deleted = v.deleted === true;
    const values: AccountSummaryChange['values'] = {};
    for (const [key, value] of Object.entries(data)) {
        if (!Object.hasOwn(accountSummarySpec, key)) return bad('invalid_field', 'data.' + key);
        const field = key as AccountSummaryField, spec: { kind: Kind; max?: number; required?: true } = accountSummarySpec[field];
        const empty = value === null || value === undefined || value === '';
        if (empty) {
            if (spec.required && !deleted) return bad('invalid_field', 'data.' + key);
            values[field] = null; continue;
        }
        if (spec.kind === 'bool') { if (typeof value !== 'boolean') return bad('invalid_field', 'data.' + key); values[field] = value; continue; }
        if (spec.kind === 'int') {
            if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2147483647) return bad('invalid_field', 'data.' + key);
            values[field] = value; continue;
        }
        if (typeof value !== 'string' || !clean(value)) return bad('invalid_field', 'data.' + key);
        if (spec.kind === 'time') {
            const time = Date.parse(value);
            if (!Number.isFinite(time)) return bad('invalid_field', 'data.' + key);
            values[field] = new Date(time).toISOString();
        } else {
            if (value.length > spec.max!) return bad('invalid_field', 'data.' + key);
            values[field] = value;
        }
    }
    // A removed account needs only its ID; every other post carries the required fields so a row is never half-known.
    if (!deleted) for (const [key, spec] of Object.entries(accountSummarySpec) as [AccountSummaryField, { required?: true }][])
        if (spec.required && !values[key]) return bad('invalid_field', 'data.' + key);
    return { ok: true, type: accountSummaryType, value: { account_id: v.entity_id as string, revision, deleted, values } };
}
function parseStats(item: unknown): ParsedEntity {
    const checked = envelope(item, ['type', 'schema_version', 'entity_id', 'revision', 'data']);
    if (!checked.ok) return checked;
    const v = checked.v, revision = bigint(v.revision);
    if (revision === undefined) return bad('invalid_field', 'revision');
    const data = dataOf(v);
    if (!data) return bad('invalid_field', 'data');
    const values: AccountStatsChange['values'] = {};
    for (const [key, value] of Object.entries(data)) {
        if (!(accountStatsFields as readonly string[]).includes(key)) return bad('invalid_field', 'data.' + key);
        const field = key as AccountStatsField;
        if (value === null || value === undefined) { values[field] = null; continue; }
        if (field === 'last_active_at') {
            if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return bad('invalid_field', 'data.' + key);
            values[field] = new Date(value).toISOString(); continue;
        }
        const parsed = bigint(value);
        if (parsed === undefined) return bad('invalid_field', 'data.' + key);
        values[field] = parsed.toString();
    }
    return { ok: true, type: accountStatsType, value: { account_id: v.entity_id as string, revision, values } };
}
/** Parses one entity item of `POST /internal/v1/ingest/entities` by its type. */
export function parseEntity(item: unknown): ParsedEntity {
    const type = item && typeof item === 'object' ? (item as { type?: unknown }).type : undefined;
    if (type === accountSummaryType) return parseSummary(item);
    if (type === accountStatsType) return parseStats(item);
    return bad(item && typeof item === 'object' && !Array.isArray(item) ? 'unsupported_type' : 'invalid_item', 'type');
}
export const parseAccountSummary = parseSummary;
