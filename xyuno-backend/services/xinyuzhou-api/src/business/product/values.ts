import { randomUUID } from 'node:crypto';
import { requireValue } from '../rules.js';
export const id = (prefix: string) => `${prefix}_${randomUUID()}`;
export const json = (value: unknown) => JSON.stringify(value);
export function positive(value: unknown, name = 'amount', max = 1000000000000): number { requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max, 'invalid_amount', `${name}必须为1至${max}的整数。`); return value; }
export function nonnegative(value: unknown, name = 'amount', max = 1000000000000): number { requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max, 'invalid_amount', `${name}必须为0至${max}的整数。`); return value; }
export function bool(value: unknown, name: string): boolean { requireValue(typeof value === 'boolean', 'invalid_field', `${name}必须为布尔值。`); return value; }
export function enumValue<T>(value: unknown, values: readonly T[], name: string): T { requireValue(values.includes(value as T), 'invalid_field', `${name}不支持该值。`); return value as T; }
export function list<T extends {
    id: string;
}>(rows: T[], limit: number) { const items = rows.slice(0, limit); return { items, next_cursor: rows.length > limit ? items[items.length - 1].id : null }; }
export function pagination(search: {
    get(name: string): string | null;
}) { const limit = Number(search.get('limit') || 30); requireValue(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_pagination', 'limit must be 1–100'); const cursor = search.get('cursor') || ''; requireValue(cursor.length <= 160, 'invalid_pagination', 'Invalid cursor'); return { limit, cursor }; }
export { list as page };
