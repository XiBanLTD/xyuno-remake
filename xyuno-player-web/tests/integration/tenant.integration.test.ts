// 1-9 跨租户：两个租户各一个玩家和一个运营身份（tenant-a 的 dealer、tenant-b 的 dealer-b）。
// v1 的租户边界在运营与账务一侧：审核与客服工单、举报工单、流程、商品与兑换码、账本都按租户隔离，运营只看得到本租户；
// 玩家侧的工单、素材、会话、任务只属于本人。已发布作品、作者页、发现页与社交关系不按租户隔离（平台全局，V4 同样如此，见下面的现状用例）。
import { beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { catalogQuery } from '../../apps/player-web/src/services/catalog-query';
import { acting, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let alice: Awaited<ReturnType<typeof registerPlayer>>, aliceFriend: Awaited<ReturnType<typeof registerPlayer>>, bella: Awaited<ReturnType<typeof registerPlayer>>;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = (player: typeof alice) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
/** 被拒：403 或 404（存在性不泄露）；allowed 可放宽到参数无效（引用他人素材返回 400）。 */
const hidden = async (run: () => Promise<unknown>, label: string, allowed = [403, 404]) => {
  const error = await failure(run);
  expect([label, error?.status !== undefined && allowed.includes(error.status)]).toEqual([label, true]);
};
let publication: any, post: any, ticket: any, image: { id: string };
const png = () => new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))], 'shot.png', { type: 'image/png' });
const orderOf = async (token: string, source: string, caseId?: string) => {
  const rows = (await client.fixture.call('GET', '/admin/v1/product/work-orders?limit=100&source=' + source, undefined, { actor: token })).items;
  return caseId ? rows.find((row: any) => row.case_id === caseId) : rows;
};
beforeAll(async () => {
  client = await startClient('player_tenants', { business: true });
  alice = await registerPlayer(client, 'alice');
  aliceFriend = await registerPlayer(client, 'friend');
  bella = await registerPlayer(client, 'bella', undefined, 'tenant-b');
  // 两个租户各自的审核与客服流程，审核人是各租户自己的运营身份。
  for (const [tenant, reviewer] of [['tenant-a', 'dealer'], ['tenant-b', 'dealer-b']] as const) {
    for (const [source, domain, actions] of [['publication', 'review', ['publish']], ['support', 'support', ['resolve']], ['report', 'report', ['none', 'hide']]] as const) {
      const created = await client.admin('POST', 'workflows', { tenant_id: tenant, source, domain, config: { name: source + tenant, reviewers: [reviewer === 'dealer' ? 'tenant-a' : 'tenant-b'], actions, reasons: ['复核'], checks: [] } });
      await client.admin('POST', 'workflows/' + created.id + '/publish', { revision: created.revision });
    }
  }
}, 180_000);
let other: any;
describe('租户边界：运营、工单与账务按租户隔离', () => {
  test('审核工单只给本租户的运营：tenant-b 的运营看不到 tenant-a 的送审，也不能处理', async () => {
    const work = await as(alice).write('/works', 'POST', { kind: 'character', name: '甲租户的角色', content: { identity: '钟表匠', opening: '雨夜。', introduction: '简介', tags: ['原创'] } }, randomUUID());
    publication = await as(alice).write('/publications', 'POST', { work_id: work.id, visibility: 'public' }, randomUUID());
    expect(await orderOf('dealer-b', 'publication', publication.review_id)).toBeUndefined();
    const waiting = await orderOf('dealer', 'publication', publication.review_id);
    expect(waiting).toMatchObject({ tenant_id: 'tenant-a', state: 'assigned' });
    await client.fixture.call('GET', '/admin/v1/product/work-orders/' + waiting.id, undefined, { actor: 'dealer-b', status: 404, code: 'not_found', route: '/admin/v1/product/work-orders/:id' });
    const detail = await client.fixture.call('GET', '/admin/v1/product/work-orders/' + waiting.id, undefined, { actor: 'dealer', route: '/admin/v1/product/work-orders/:id' });
    await client.fixture.call('POST', '/admin/v1/product/work-orders/' + waiting.id + '/decide', { revision: detail.revision, conclusion: 'approved', age_rating: 'general' }, { actor: 'dealer-b', status: 404, code: 'not_found', route: '/admin/v1/product/work-orders/:id/decide' });
    const done = await client.fixture.call('POST', '/admin/v1/product/work-orders/' + waiting.id + '/decide', { revision: detail.revision, conclusion: 'approved', age_rating: 'general' }, { actor: 'dealer', route: '/admin/v1/product/work-orders/:id/decide' });
    expect(done.state).toBe('completed');
    // 反向：tenant-b 自己的送审只有 tenant-b 的运营处理得了。
    const mine = await as(bella).write('/works', 'POST', { kind: 'character', name: '乙租户的角色', content: { identity: '船长', opening: '潮声。', introduction: '简介' } }, randomUUID());
    other = await as(bella).write('/publications', 'POST', { work_id: mine.id, visibility: 'public' }, randomUUID());
    expect(await orderOf('dealer', 'publication', other.review_id)).toBeUndefined();
    expect(await orderOf('dealer-b', 'publication', other.review_id)).toMatchObject({ tenant_id: 'tenant-b' });
  }, 120_000);
  test('客服：工单与附件只属于本人，运营只看本租户', async () => {
    image = await as(alice).upload(png());
    ticket = await as(alice).write('/support/tickets', 'POST', { subject: '甲租户的问题', text: '内容', attachments: [image.id] }, randomUUID());
    await hidden(() => as(bella).read('/support/tickets/' + ticket.id), '读工单');
    await hidden(() => as(bella).write('/support/tickets/' + ticket.id + '/messages', 'POST', { text: '越权' }, randomUUID()), '回复工单');
    await hidden(() => as(bella).write('/support/tickets/' + ticket.id, 'PATCH', { status: 'closed' }, randomUUID()), '关闭工单');
    await as(bella).read('/me');
    expect((await fetch('/webapp2/api/v1/assets/' + image.id + '/content')).status).toBe(404);
    // 用别人的 asset_* 提交自己的工单被拒（引用校验返回 400 或 404）。
    await hidden(() => as(bella).write('/support/tickets', 'POST', { subject: '借图', text: '内容', attachments: [image.id] }, randomUUID()), '引用他人素材', [400, 403, 404]);
    expect(await orderOf('dealer-b', 'support', ticket.id)).toBeUndefined();
    expect(await orderOf('dealer', 'support', ticket.id)).toMatchObject({ tenant_id: 'tenant-a' });
    await client.fixture.call('GET', '/admin/v1/product/tickets/' + ticket.id, undefined, { actor: 'dealer-b', status: 404, code: 'not_found', route: '/admin/v1/product/tickets/:id' });
    await client.fixture.call('POST', '/admin/v1/product/tickets/' + ticket.id + '/messages', { text: '越权回复' }, { actor: 'dealer-b', status: 404, code: 'not_found', route: '/admin/v1/product/tickets/:id/messages' });
    const mine = await as(bella).write('/support/tickets', 'POST', { subject: '乙租户的问题', text: '内容' }, randomUUID());
    expect(await orderOf('dealer-b', 'support', mine.id)).toMatchObject({ tenant_id: 'tenant-b' });
    expect(await orderOf('dealer', 'support', mine.id)).toBeUndefined();
    expect((await orderOf('dealer-b', 'support') as any[]).every(row => row.tenant_id === 'tenant-b')).toBe(true);
  }, 120_000);
  test('举报工单按被举报账号所在租户路由：运营只看得到本租户的', async () => {
    post = await as(alice).write('/social/posts', 'POST', { text: '甲租户的动态', visibility: 'public' }, randomUUID());
    const same = await as(aliceFriend).write('/reports', 'POST', { target_type: 'post', target_id: post.id, reason: '同租户' }, randomUUID());
    expect(await orderOf('dealer', 'report', same.id)).toMatchObject({ tenant_id: 'tenant-a' });
    expect(await orderOf('dealer-b', 'report', same.id)).toBeUndefined();
    const reported = await as(alice).write('/reports', 'POST', { target_type: 'account', target_id: bella.session.account_id, reason: '骚扰' }, randomUUID());
    expect(await orderOf('dealer-b', 'report', reported.id)).toMatchObject({ tenant_id: 'tenant-b' });
    expect(await orderOf('dealer', 'report', reported.id)).toBeUndefined();
  }, 120_000);
  test('商品与兑换码按租户：tenant-b 的商品 tenant-a 看不到也买不了', async () => {
    const product = await client.admin('POST', 'catalog', { tenant_id: 'tenant-b', name: '乙租户的积分包', kind: 'credits', price: 0, config: { credits: 1_000_000 } });
    const names = async (player: typeof alice) => ((await as(player).read('/commerce/catalog?limit=30')).items as any[]).map(row => row.name);
    expect(await names(bella)).toContain('乙租户的积分包');
    expect(await names(alice)).not.toContain('乙租户的积分包');
    await hidden(() => as(alice).write('/commerce/orders', 'POST', { product_id: product.id }, randomUUID()), '买另一租户的商品');
    const code = await client.admin('POST', 'cdk', { tenant_id: 'tenant-b', amount: 1_000_000, max_uses: 5 });
    await hidden(() => as(alice).write('/commerce/cdk/redeem', 'POST', { code: code.code }, randomUUID()), '兑换另一租户的兑换码');
    expect((await as(bella).write('/commerce/cdk/redeem', 'POST', { code: code.code }, randomUUID())).redeemed).toBe(true);
  }, 120_000);
  test('会话、任务、请求、草稿作品只属于本人', async () => {
    const work = await as(alice).write('/works', 'POST', { kind: 'character', name: '私有角色', content: { identity: '角色', opening: '开场。' } }, randomUUID());
    const conversation = await as(alice).write('/conversations', 'POST', { work_id: work.id }, randomUUID());
    await hidden(() => as(bella).read('/conversations/' + conversation.id), '会话');
    await hidden(() => as(bella).read('/conversations/' + conversation.id + '/messages'), '消息');
    await hidden(() => as(bella).read('/requests/' + randomUUID()), '请求结果');
    await hidden(() => as(bella).read('/tasks/' + randomUUID()), '任务');
    await hidden(() => as(bella).read('/works/' + work.id), '作品草稿');
  }, 120_000);
});
describe('现状：已发布作品、作者页与社交关系是平台全局的', () => {
  // 设计 6.2 写"发现页不出现另一租户的作品"。v1 的目录、作者页和社交查询都没有租户条件，V4（8c08553 的 library.mjs）同样没有，
  // 租户隔离只在运营与账务一侧。下面把这个事实固定下来，将来若引入内容的租户隔离，这些断言要随之改。
  test('tenant-b 的玩家能在发现页看到并读取 tenant-a 已发布的作品与作者页', async () => {
    const discover = { family: 'discovery', sort: 'new', kind: 'role', query: '', category: '全部', topic: '全部分类', filters: {}, filterKeys: [] };
    const seen = async (player: typeof alice) => ((await as(player).read('/catalog/works?' + catalogQuery(discover))).items as any[]).map(item => item.id);
    expect(await seen(aliceFriend)).toContain(publication.id);
    expect(await seen(bella)).toContain(publication.id);
    expect((await as(bella).read('/authors/' + alice.session.account_id)).id).toBe(alice.session.account_id);
  }, 120_000);
  test('社交关系与动态不按租户限制', async () => {
    const b = as(bella);
    expect((await b.write('/social/relations', 'POST', { target_id: alice.session.account_id, kind: 'follow' }, randomUUID())).status).toBe('active');
    expect(((await b.read('/social/posts')).items as any[]).map(row => row.id)).toContain(post.id);
  }, 120_000);
});
