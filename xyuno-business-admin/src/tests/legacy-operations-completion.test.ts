import { describe, it, expect } from 'vitest';
import { legacyConfigForm } from '../live/compat/v0/legacy-forms';
import { legacyResourcePath } from '../live/compat/v0/legacy-product';
import { legacyOperationActions } from '../live/compat/v0/shared-operations';
import { isLegacyAllowedRequest } from '../live/compat/v0/legacy-routes';
import { commerceForm } from '../live/domains/commerce/forms';

describe('fixed old product operations', () => {
  it('blocks direct review decisions at the old browser boundary', () => {
    expect(isLegacyAllowedRequest('POST', 'product/reviews/r1/decision')).toBe(false);
  });
  it('uses the original amount scale and config for catalog and activity creation', () => {
    const catalog = commerceForm('catalog', '新建');
    expect(catalog.body({ ...catalog.initial, name: '会员', kind: 'membership', price: '2.5', days: '30', beneficiary: 'account1', share: '12.5' })).toEqual({ name: '会员', kind: 'membership', price: 2500000, enabled: true, config: { days: 30, label: '会员' }, beneficiary_id: 'account1', share_bps: 1250 });
    expect(legacyOperationActions('catalog', {}).some(action => action.label === '编辑')).toBe(true);
    const activity = commerceForm('activities', '编辑', { id: 'a1', starts_at: '2026-12-01T10:20:45Z', primary_reward: 2500000 });
    expect(activity.body(activity.initial).starts_at).toBe('2026-12-01T10:20:45Z');
    expect(activity.body(activity.initial).primary_reward).toBe(2500000);
  });
  it('keeps invitation generation and revision lifecycle independent of v1 policy records', () => {
    const generate = legacyConfigForm('registration-invites', '生成邀请码');
    expect(generate.body({ count: '10' })).toEqual({ count: 10 });
    expect(() => generate.validate?.({ count: 1.5 })).toThrow('整数');
    const resume = legacyConfigForm('registration-invites', '恢复邀请码', { id: 1, state: 'paused', revision: 4 });
    expect(resume.body({})).toEqual({ state: 'active', revision: 4 });
    const remove = legacyConfigForm('registration-invites', '删除邀请码', { id: 1, revision: 5 });
    expect(remove.method).toBe('DELETE'); expect(remove.body({})).toEqual({ revision: 5 });
  });
  it('preserves old price revision, CDK units, and invitation reward units', () => {
    const price = legacyConfigForm('prices', '编辑', { model: 'model1', revision: 7 });
    expect(price.body({ ...price.initial, unit: '1.25' })).toMatchObject({ model: 'model1', revision: 7, unit_price: 1250000 });
    expect(legacyConfigForm('cdk', '生成').body({ amount: '10.1' })).toEqual({ amount: 10100000, max_uses: 1 });
    const policy = legacyConfigForm('invite-policy', '编辑', { tenant_id: 't1' });
    expect(policy.body({ ...policy.initial, bind: '1', conversation: '2' })).toMatchObject({ tenant_id: 't1', bind_reward: 1000000, conversation_reward: 2000000 });
  });
  it('passes complete dashboard filters and validates custom time bounds', () => {
    const path = legacyResourcePath('dashboard', { view: 'push', range: 'custom', from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', tenant_id: 't1', kind: 'character', moderation_status: 'approved', tag: 'a', author: 'b', push_q: ' c ', push_page: '2' });
    const params = new URLSearchParams(path.split('?')[1]);
    expect(params.get('range')).toBe('custom'); expect(params.get('push_q')).toBe('c'); expect(params.get('author')).toBe('b'); expect(params.get('from')).toBe('2026-12-01T00:00:00.000Z');
    expect(() => legacyResourcePath('dashboard', { range: 'custom', from: '2026-12-02', to: '2026-12-01' })).toThrow('起止时间');
  });
  it('allows only exact operational routes', () => {
    for (const path of ['catalog', 'activities', 'registration-invites', 'cdk', 'prices', 'invite-policy', 'dashboard/push-weights']) expect(isLegacyAllowedRequest('POST', 'product/' + path)).toBe(true);
    expect(isLegacyAllowedRequest('GET', 'product/publications/p1/stats')).toBe(true);
    expect(isLegacyAllowedRequest('POST', 'product/prices/other')).toBe(false);
    expect(isLegacyAllowedRequest('POST', 'product/dashboard/push-weights/extra')).toBe(false);
  });
});
