// 1-7 沙箱钱包：v1 的单位、账本文案、签到日期，以及玩家端不再请求 V4 钱包接口。
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkinDay, ledgerReason, points, shanghaiDay, signedToday } from '../../apps/player-web/src/services/v1-wallet';
const source = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
describe('v1 钱包的单位与文案', () => {
  test('微积分换算为积分，最多保留 6 位小数', () => {
    expect([points(0), points(undefined), points(1_000_000), points(1_500_000), points(1), points(20_000_000)]).toEqual(['0', '0', '1', '1.5', '0.000001', '20']);
  });
  test('账本的英文 reason 显示中文，未知的返回空串由调用方回退', () => {
    expect(ledgerReason('sandbox_topup')).toBe('沙箱充值');
    expect(ledgerReason('daily_checkin')).toBe('每日签到');
    expect(ledgerReason('cdk_redeem')).toBe('兑换码');
    expect(ledgerReason('something_new')).toBe('');
  });
});
describe('签到日期按北京时间', () => {
  test('UTC 16:00 之后已是北京时间的次日', () => {
    expect(shanghaiDay(new Date('2026-12-29T15:59:59Z'))).toBe('2026-12-29');
    expect(shanghaiDay(new Date('2026-12-29T16:00:00Z'))).toBe('2026-12-30');
  });
  test('v1 的签到记录 day 是当天零点的 ISO 时间，按日期部分比较', () => {
    const rows = [{ day: '2026-12-30T00:00:00.000Z', amount: '1000000' }];
    expect(checkinDay(rows[0])).toBe('2026-12-30');
    expect(signedToday(rows, new Date('2026-12-29T17:00:00Z'))).toBe(true);
    expect(signedToday(rows, new Date('2026-12-30T17:00:00Z'))).toBe(false);
    expect(signedToday([], new Date())).toBe(false);
  });
});
describe('V4 钱包接口不再被钱包与签到页请求', () => {
  test('个人页的钱包与活动页用 v1 的沙箱组件，不再读 /wallet/profile', () => {
    const personal = source('apps/player-web/src/views/PersonalView.vue');
    expect(personal).not.toContain("productRequest('/wallet/profile')");
    expect(personal).toContain('<SandboxWallet');
    expect(personal).toContain('<SandboxCheckin');
    expect(personal).not.toContain('<WalletOverview');
    expect(personal).not.toContain('<CheckinJourney');
    for (const file of ['SandboxWallet', 'SandboxCheckin']) expect(source(`apps/player-web/src/components/${file}.vue`)).not.toMatch(/\/(wallet|points)\//);
  });
  test('应用能力读 /api/v1/capabilities（含 business.payments），积分与会员页不再被重定向到充电中心', () => {
    const store = source('packages/web-shared/src/store.ts');
    expect(store).toContain("client.request<Capabilities>('/api/v1/capabilities')");
    expect(store).not.toContain("{page:'charging', tab:'membership'");
    expect(store).not.toContain("target.page === 'points' ?");
  });
});
