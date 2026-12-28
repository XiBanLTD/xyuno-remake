import test from 'node:test';
import assert from 'node:assert/strict';
import { AuditService } from '../src/business/audit.js';
import type { AuditItem, AuditRepository } from '../src/ports/audit.js';

// 用户 2026-12-28 决定（PG1）：审计详情每页统一为 10 条。
for (const total of [0, 9, 10, 11, 20, 21, 55]) {
    test(`resource audit pages contain ten records without gaps or duplicates (${total} records)`, async () => {
        const items: AuditItem[] = Array.from({ length: total }, (_, i) => ({ id: `access:${i + 1}`, actor_id: 'owner', action: 'read', target: 'owner', status: 'ok', created_at: '2026-01-01T00:00:00Z', result: {} }));
        const repository: AuditRepository = {
            detail: async () => ({ id: 'owner' }),
            sourceItems: async (actor, scope, limit) => {
                assert.equal(actor, 'owner');
                assert.deepEqual(scope, { kind: 'account', id: 'owner' });
                return items.toReversed().slice(0, limit);
            },
        };
        const service = new AuditService(repository);
        const seen: string[] = [];
        for (let offset = 0; offset <= total; offset += 10) {
            const result = await service.detail({ id: 'owner', name: 'owner', role: 'dealer' }, new Map([['kind', 'account'], ['id', 'owner'], ['offset', String(offset)]]));
            assert.equal(result.offset, offset);
            assert.equal(result.items.length, Math.min(10, total - offset));
            assert.equal(result.has_more, offset + 10 < total);
            seen.push(...result.items.map(item => item.id));
        }
        assert.deepEqual(seen, items.toReversed().map(item => item.id));
    });
}
