import { createHash } from 'node:crypto';
import type { MutationUnitOfWork } from '../ports/idempotency.js';

export class MutationError extends Error {
  constructor(readonly code: 'idempotency_key_required' | 'idempotency_conflict', message: string) { super(message); }
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(Reflect.get(value, key))]));
  return value;
}
export function fingerprint(value: unknown): string {
  // Match the old canonicalizer, including Date objects and undefined handling.
  const serialized = JSON.stringify(canonical(value));
  if (serialized === undefined) throw new TypeError('Cannot hash undefined');
  return createHash('sha256').update(serialized).digest('hex');
}
export async function runMutation(unit: MutationUnitOfWork, accountId: string, key: unknown, request: unknown): Promise<unknown> {
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_.:-]{8,160}$/.test(key))
    throw new MutationError('idempotency_key_required', '写操作需要 Idempotency-Key。');
  return unit.run(async scope => {
    await scope.idempotency.lockAccount(accountId);
    const hash = fingerprint(request);
    const existing = await scope.idempotency.find(accountId, key);
    if (existing) {
      if (existing.fingerprint !== hash)
        throw new MutationError('idempotency_conflict', '同一请求 ID 已用于不同内容。');
      return existing.result;
    }
    const result = await scope.perform();
    await scope.idempotency.save(accountId, key, hash, result);
    return result;
  });
}
