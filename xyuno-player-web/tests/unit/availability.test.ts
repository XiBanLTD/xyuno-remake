// 1-8 未开放入口：v1 没有对应接口的功能，按钮级由 v1Features 关闭，整页由 v1023 路由表标 deferred（深链显示"暂未开放"，不发请求）。
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { v1DeferredPages, v1Features } from '../../apps/player-web/src/services/v1-availability';
import { isV1023Visible, merchantPayments, routeAvailable, v1023Capability } from '../../packages/web-shared/src/v1023';
const root = new URL('../../', import.meta.url).pathname;
const walk = (directory: string): string[] => readdirSync(directory).flatMap(name => {
  const path = join(directory, name);
  return statSync(path).isDirectory() ? (name === 'node_modules' || name === 'dist' ? [] : walk(path)) : /\.(vue|ts)$/.test(name) ? [path] : [];
});
const files = [...walk(join(root, 'apps/player-web/src')), ...walk(join(root, 'packages/web-shared/src'))].map(path => ({ path: relative(root, path), text: readFileSync(path, 'utf8') }));
describe('按钮级入口（v1Features）', () => {
  test('清单：开关取值（关闭的是 v1 仍没有的功能，importCard 自批 6 起开放）', () => {
    expect(v1Features).toEqual({
      followFeed: false, importCard: true, rewriteMessage: false, readerCommands: false,
      sandboxFeedback: false, chargeQuestion: false, supportAssistant: false, inviteReward: true,
    });
  });
  test('每个开关都有对应页面或组件在用，不是死开关', () => {
    for (const key of Object.keys(v1Features)) {
      const users = files.filter(file => !file.path.endsWith('v1-availability.ts') && file.text.includes('v1Features.' + key));
      expect([key, users.length > 0]).toEqual([key, true]);
    }
  });
});
describe('整页入口（v1023 路由表）', () => {
  const paymentsOn = { business: { accounts: true, payments: { available: true } }, v1023: { deferred_routes: [] } };
  test('清单内的页面都标 deferred，有名称与原因，即使服务端报告可用也不开放', () => {
    for (const page of v1DeferredPages) {
      const capability = v1023Capability(page);
      expect([page, capability.availability]).toEqual([page, 'deferred']);
      expect(capability.label).not.toBe(page);
      expect(capability.reason).toBeTruthy();
      expect(isV1023Visible(page)).toBe(false);
      expect([page, routeAvailable(page, paymentsOn)]).toEqual([page, false]);
    }
  });
  test('v1 的沙箱钱包页：积分与会员在沙箱支付可用时开放，商户支付开放后不再开放（沙箱与真实支付不并存）', () => {
    expect(routeAvailable('points', paymentsOn)).toBe(true);
    expect(routeAvailable('membership', paymentsOn)).toBe(true);
    expect(routeAvailable('points', { business: {} })).toBe(false);
    expect(routeAvailable('membership', {})).toBe(false);
    const merchant = { business: { payments: { available: true, mode: 'merchant' } } };
    expect([routeAvailable('points', merchant), routeAvailable('membership', merchant)]).toEqual([false, false]);
  });
  test('充电中心的目录只在商户支付开放时读取', () => {
    expect(merchantPayments({ business: { payments: { available: true, mode: 'merchant' } } })).toBe(true);
    expect(merchantPayments({ business: { payments: { available: true, mode: 'sandbox' } } })).toBe(false);
    expect(merchantPayments({ business: { payments: { available: false, mode: 'merchant' } } })).toBe(false);
    expect(merchantPayments({})).toBe(false);
  });
  test('作品数据分析在批 5 开放，创作者收益与创作者中心没有开关，整页清单为空', () => {
    expect(v1DeferredPages).toEqual([]);
    expect([v1023Capability('workAnalysis').availability, routeAvailable('workAnalysis', paymentsOn), isV1023Visible('workAnalysis')]).toEqual(['v1', true, true]);
    expect(Object.keys(v1Features)).not.toContain('creatorCenter');
    expect(Object.keys(v1Features)).not.toContain('workAnalysis');
  });
  test('钱包与电量明细在批 2 开放，充电中心、充电记录与邀请奖励在批 3 开放', () => {
    for (const page of ['wallet', 'walletLedger']) {
      expect([page, v1023Capability(page).availability, routeAvailable(page, paymentsOn)]).toEqual([page, 'v1', true]);
      expect(v1DeferredPages).not.toContain(page);
    }
    for (const page of ['charging', 'chargingOrders', 'inviteReward']) {
      expect([page, v1023Capability(page).availability, routeAvailable(page, paymentsOn)]).toEqual([page, 'v1', true]);
      expect(v1DeferredPages).not.toContain(page);
    }
    expect(v1DeferredPages).toEqual([]);
  });
  test('支付相关的积分中心组件只在整页入口里渲染，且只被页面与个人页引用', () => {
    const wallet = /(ChargingCenter|MembershipCenter|PointsPurchase|WalletOverview|WalletLedger|WalletConsumption|WalletTurnCards|DailyTasks|MembershipDailyReward|CheckinJourney|WalletLegacyHistory|TimedWalletBalance)\.vue/;
    const importers = files.filter(file => !wallet.test(file.path) && new RegExp("import [^\\n]*(" + wallet.source.replace('\\.vue', '') + ")[^\\n]*from").test(file.text));
    expect(importers.map(file => file.path).sort()).toEqual(['apps/player-web/src/views/CommunityView.vue', 'apps/player-web/src/views/PersonalView.vue']);
    const community = importers.find(file => file.path.endsWith('CommunityView.vue'))!.text;
    expect(community).toContain(`<ChargingCenter v-if="page === 'charging' || page === 'chargingOrders'"`);
    expect(community).toContain(`<WalletOverview v-else-if="page === 'wallet' && walletPlan?.billing"`);
    expect(community).toContain(`<WalletLedger v-else-if="page === 'walletLedger'"`);
    expect(importers.find(file => file.path.endsWith('PersonalView.vue'))!.text).not.toMatch(/ChargingCenter|PointsPurchase|MembershipCenter/);
  });
});
