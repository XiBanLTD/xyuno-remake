// 批 4 徽章与系统通知 × 真实本地 v1 Client（Client 与 Business 分进程、案卷归档开启）：
// 徽章由运营经 Business 命令发放，玩家端读取并佩戴；无奖励通知直接送达，带奖励通知经 notice_grant 工单批准后才可领取，领取只入账一次。
import { beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { notificationPages } from '../../apps/player-web/src/services/notification-pages';
import { acting, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
const P = 1_000_000;
let client: Awaited<ReturnType<typeof startClient>>;
let alice: Awaited<ReturnType<typeof registerPlayer>>, bob: Awaited<ReturnType<typeof registerPlayer>>;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = (player: typeof alice) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
beforeAll(async () => {
  client = await startClient('player_badges_notices', { business: true });
  alice = await registerPlayer(client, 'alice');
  bob = await registerPlayer(client, 'bob');
  const flow = await client.admin('POST', 'workflows', { tenant_id: 'tenant-a', source: 'notice_grant', domain: 'notice_grant', config: { name: '通知发奖', reviewers: ['operator-root'], actions: ['send_notice'], reasons: [], checks: [] } });
  await client.admin('POST', 'workflows/' + flow.id + '/publish', { revision: flow.revision });
}, 180_000);
const available = async (player: typeof alice) => Number((await as(player).read('/wallet/sources?view=balances')).available);
const systemEvents = async (player: typeof alice) => (await notificationPages(path => as(player).read(path), 'system', undefined, '', () => true))!.items as any[];
describe('徽章', () => {
  test('运营经 Business 创建并发放，玩家读到自己的徽章并最多佩戴三枚，别人的徽章不能佩戴', async () => {
    const made: any[] = [];
    for (const name of ['先锋', '创作者', '长跑', '收藏家']) made.push(await client.admin('POST', 'badges', { action: 'create', name, icon: 'star', color: 'gold' }));
    expect(await as(alice).read('/badges').then(page => page.items)).toEqual([]);
    for (const badge of made) {
      const granted = await client.admin('POST', 'badges', { action: 'grant', id: badge.id, revision: badge.revision, account_id: alice.session.account_id });
      expect(granted.changed).toBe(true);
    }
    // 同一次发放换个键重放仍只发一次。
    expect((await client.admin('POST', 'badges', { action: 'grant', id: made[0].id, revision: made[0].revision, account_id: alice.session.account_id })).changed).toBe(false);
    const mine = await as(alice).read('/badges');
    expect(mine.items.map((item: any) => item.name).sort()).toEqual(['先锋', '创作者', '收藏家', '长跑'].sort());
    expect(mine.items.every((item: any) => item.slot === null)).toBe(true);
    const worn = await as(alice).write('/badges', 'POST', { ids: [made[2].id, made[0].id] });
    expect(worn.items.filter((item: any) => item.slot).map((item: any) => [item.slot, item.name])).toEqual([[1, '长跑'], [2, '先锋']]);
    expect((await failure(() => as(alice).write('/badges', 'POST', { ids: made.map(item => item.id) })))?.code).toBe('invalid_badges');
    expect((await failure(() => as(bob).write('/badges', 'POST', { ids: [made[0].id] })))?.code).toBe('badge_missing');
    expect(await as(bob).read('/badges').then(page => page.items)).toEqual([]);
    // 发放留有审计，收回后不再佩戴。
    const audit = (await client.fixture.db.query("SELECT actor_id,resource_id FROM product_operations WHERE action='badge.grant'")).rows;
    expect(audit.length).toBe(4);
    await client.admin('POST', 'badges', { action: 'revoke', id: made[0].id, revision: made[0].revision, account_id: alice.session.account_id });
    expect((await as(alice).read('/badges')).items.some((item: any) => item.id === made[0].id)).toBe(false);
  }, 120_000);
});
describe('系统通知', () => {
  const send = (body: Record<string, unknown>) => client.admin('POST', 'notices', { tenant_id: 'tenant-a', title: '活动', text: '正文', all: false, ids: [alice.session.account_id], expected: 1, reward: 'none', ...body }, { key: randomUUID() });
  test('无奖励通知直接送达，不进工单', async () => {
    const sent = await send({ title: '维护通知' });
    expect(sent.status).toBe('sent');
    expect((await systemEvents(alice)).find(row => row.resource_id === sent.id)).toMatchObject({ kind: 'system_notice', payload: { title: '维护通知', reward: 'none' } });
    expect((await systemEvents(bob)).some(row => row.resource_id === sent.id)).toBe(false);
    await delay(800);
    expect((await client.admin('GET', 'work-orders?domain=notice_grant')).items.some((item: any) => item.case_id === sent.id)).toBe(false);
  }, 120_000);
  test('带奖励通知经工单批准后才送达，领取只入账一次，别人领不了', async () => {
    const batch = await send({ title: '补偿', reward: 'general', points: 5 });
    expect(batch.status).toBe('pending');
    expect((await systemEvents(alice)).some(row => row.resource_id === batch.id)).toBe(false);
    expect((await failure(() => as(alice).write('/commerce/notices/claim', 'POST', { id: batch.id })))?.code).toBe('notice_unavailable');
    let row: any;
    for (let attempt = 0; attempt < 40 && !row; attempt++) {
      row = (await client.admin('GET', 'work-orders?domain=notice_grant')).items.find((item: any) => item.case_id === batch.id);
      if (!row) await delay(250);
    }
    expect(row).toBeTruthy();
    const order = await client.admin('GET', 'work-orders/' + row.id);
    const decided = await client.admin('POST', 'work-orders/' + order.id + '/decide', { revision: order.revision, conclusion: 'approved', reason: '同意' }, { key: randomUUID() });
    expect(decided.state).toBe('completed');
    const event = (await systemEvents(alice)).find(item => item.resource_id === batch.id);
    expect(event).toMatchObject({ kind: 'system_notice', payload: { reward: 'general', points: 5 } });
    expect(event.payload.claimed_at).toBeUndefined();
    const before = await available(alice);
    const results = await Promise.all(Array.from({ length: 5 }, () => as(alice).write('/commerce/notices/claim', 'POST', { id: batch.id })));
    // 同时五次领取，都得到同一个领取时间，账本只增加一份。
    expect(new Set(results.map(item => item.claimed_at)).size).toBe(1);
    expect(await available(alice) - before).toBe(5 * P);
    expect((await systemEvents(alice)).find(item => item.resource_id === batch.id).payload.claimed_at).toBeTruthy();
    expect((await failure(() => as(bob).write('/commerce/notices/claim', 'POST', { id: batch.id })))?.code).toBe('notice_unavailable');
    expect(await available(alice) - before).toBe(5 * P);
  }, 180_000);
  test('驳回的通知不送达也不能领取', async () => {
    const batch = await send({ title: '驳回我', reward: 'general', points: 3 });
    let row: any;
    for (let attempt = 0; attempt < 40 && !row; attempt++) {
      row = (await client.admin('GET', 'work-orders?domain=notice_grant')).items.find((item: any) => item.case_id === batch.id);
      if (!row) await delay(250);
    }
    const order = await client.admin('GET', 'work-orders/' + row.id);
    expect((await client.admin('POST', 'work-orders/' + order.id + '/decide', { revision: order.revision, conclusion: 'rejected', reason: '不合适' }, { key: randomUUID() })).state).toBe('completed');
    expect((await systemEvents(alice)).some(item => item.resource_id === batch.id)).toBe(false);
    expect((await failure(() => as(alice).write('/commerce/notices/claim', 'POST', { id: batch.id })))?.code).toBe('notice_unavailable');
  }, 180_000);
});
