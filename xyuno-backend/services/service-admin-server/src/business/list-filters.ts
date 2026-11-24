import { ManagementFailure } from './errors.js';

export function listValues(raw: string | null | undefined, allowed?: readonly string[]): string[] {
  if (!raw) return [];
  const values = raw.split(',');
  if (raw.length > 1024 || values.some(value => !/^[a-zA-Z0-9_-]{1,64}$/.test(value) || (allowed && !allowed.includes(value))))
    throw new ManagementFailure('invalid', '列表筛选值无效。');
  return [...new Set(values)].sort();
}
