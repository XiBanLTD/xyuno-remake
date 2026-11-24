import { ManagementFailure } from './errors.js';

export type ListSort<F extends string = string> = { field: F; direction: 'asc' | 'desc' };

export function listSort<F extends string>(value: string | null | undefined, fields: readonly F[]): ListSort<F> | undefined {
    if (value == null) return undefined;
    const [field, direction, ...extra] = value.split(':');
    if (extra.length || !fields.includes(field as F) || (direction !== 'asc' && direction !== 'desc'))
        throw new ManagementFailure('invalid', '排序字段或方向无效。');
    return { field: field as F, direction };
}
