// 1-9 "决定已保存但 Client 未执行"：Business 保存了决定，下发给 Client 的命令丢失，工单进入 unknown。
// 这期间玩家端读到的仍是未生效的状态（送审还在审核中、举报还是待处理、客服工单还开着），不会被当作已生效；对账后才执行并显示结果。
import { beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { catalogQuery } from '../../apps/player-web/src/services/catalog-query';
import { creatorStatuses } from '../../apps/player-web/src/services/creator-publication';
import { notificationPages } from '../../apps/player-web/src/services/notification-pages';
import { acting, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let author: Awaited<ReturnType<typeof registerPlayer>>, reader: Awaited<ReturnType<typeof registerPlayer>>;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = (player: typeof author) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
beforeAll(async () => {
  client = await startClient('player_unknown', { business: true });
  author = await registerPlayer(client, 'author');
  reader = await registerPlayer(client, 'reader');
  for (const [source, domain, actions] of [['publication', 'review', ['publish']], ['support', 'support', ['resolve']], ['report', 'report', ['none', 'hide']]] as const) {
    const created = await client.admin('POST', 'workflows', { tenant_id: 'tenant-a', source, domain, config: { name: source, reviewers: ['operator-root'], actions, reasons: ['复核'], checks: [] } });
    await client.admin('POST', 'workflows/' + created.id + '/publish', { revision: created.revision });
  }
}, 180_000);
const order = async (source: string, caseId: string) => {
  const row = (await client.admin('GET', 'work-orders?limit=100&source=' + source)).items.find((item: any) => item.case_id === caseId);
  return client.admin('GET', 'work-orders/' + row.id);
};
/** 决定在到达 Client 前丢失：Business 保存了决定，工单 unknown。 */
const decideAndLose = async (source: string, caseId: string, decision: Record<string, unknown>) => {
  const current = await order(source, caseId);
  client.commands!.loseNext();
  const result = await client.admin('POST', 'work-orders/' + current.id + '/decide', { revision: current.revision, ...decision });
  expect(client.commands!.pending()).toBe(false);
  expect(result.state).toBe('unknown');
  return current.id as string;
};
const reconcile = async (id: string) => {
  const current = await client.admin('GET', 'work-orders/' + id);
  return client.admin('POST', 'work-orders/' + id + '/reconcile', { revision: current.revision });
};
const discover = { family: 'discovery', sort: 'new', kind: 'role', query: '', category: '全部', topic: '全部分类', filters: {}, filterKeys: [] };
const catalog = async () => ((await as(reader).read('/catalog/works?' + catalogQuery(discover))).items as any[]).map(item => item.id);
const events = async (player: typeof author) => (await notificationPages(path => as(player).read(path), 'system', undefined, '', () => true))!.items as any[];
describe('送审', () => {
  test('决定丢失期间：发布仍是审核中，读者的发现页没有，作者收不到通过的通知；对账后才发布', async () => {
    const work = await as(author).write('/works', 'POST', { kind: 'character', name: '待对账的卡', content: { identity: '钟表匠', opening: '雨夜。', introduction: '简介' } }, randomUUID());
    const publication = await as(author).write('/publications', 'POST', { work_id: work.id, visibility: 'public' }, randomUUID());
    const id = await decideAndLose('publication', publication.review_id, { conclusion: 'approved', age_rating: 'general' });
    const reviews = (await as(author).read('/creator/reviews')).items;
    const publications = (await as(author).read('/publications?view=directory')).items;
    expect(reviews.find((row: any) => row.id === publication.review_id)).toMatchObject({ status: 'pending' });
    expect(publications.find((row: any) => row.id === publication.id)).toMatchObject({ visibility: 'private' });
    expect(creatorStatuses(new Map([['front', work]]), publications, reviews).front).toBe('pending');
    expect(await catalog()).not.toContain(publication.id);
    expect((await events(author)).some(row => row.kind === 'work_reviewed')).toBe(false);
    // 对账：Business 向 Client 查回执，执行并确认。
    expect((await reconcile(id)).state).toBe('completed');
    expect((await as(author).read('/publications?view=directory')).items.find((row: any) => row.id === publication.id)).toMatchObject({ visibility: 'public', moderation_status: 'approved' });
    expect(await catalog()).toContain(publication.id);
    expect((await events(author)).some(row => row.kind === 'work_reviewed')).toBe(true);
  }, 120_000);
});
describe('举报', () => {
  test('决定丢失期间：举报仍待处理，被举报的动态仍可见，举报人没有处理结果；对账后动态被隐藏', async () => {
    const post = await as(author).write('/social/posts', 'POST', { text: '待对账的动态', visibility: 'public' }, randomUUID());
    const report = await as(reader).write('/reports', 'POST', { target_type: 'post', target_id: post.id, reason: '内容不当' }, randomUUID());
    const id = await decideAndLose('report', report.id, { conclusion: 'upheld', action: 'hide', reason: '已隐藏' });
    expect((await as(reader).list('/reports')).find((row: any) => row.id === report.id)).toMatchObject({ status: 'open', resolution: '' });
    expect(((await as(reader).read('/social/posts')).items as any[]).map(row => row.id)).toContain(post.id);
    expect((await events(reader)).some(row => row.kind === 'report_resolved')).toBe(false);
    expect((await reconcile(id)).state).toBe('completed');
    expect((await as(reader).list('/reports')).find((row: any) => row.id === report.id)).toMatchObject({ status: 'resolved', resolution: '已隐藏' });
    expect(((await as(reader).read('/social/posts')).items as any[]).map(row => row.id)).not.toContain(post.id);
    expect((await events(reader)).some(row => row.kind === 'report_resolved')).toBe(true);
  }, 120_000);
});
describe('客服', () => {
  test('决定丢失期间：工单仍开着，没有结论消息；对账后关闭并留下结论', async () => {
    const ticket = await as(author).write('/support/tickets', 'POST', { subject: '待对账', text: '内容' }, randomUUID());
    const id = await decideAndLose('support', ticket.id, { conclusion: 'approved', reason: '问题已处理' });
    const during = await as(author).read('/support/tickets/' + ticket.id);
    expect(during.status).toBe('open');
    expect(during.messages.map((message: any) => message.author_role)).toEqual(['user']);
    expect((await events(author)).some(row => row.kind === 'support_reply' && row.resource_id === ticket.id)).toBe(false);
    expect((await reconcile(id)).state).toBe('completed');
    const after = await as(author).read('/support/tickets/' + ticket.id);
    expect(after.status).toBe('closed');
    expect(after.messages.at(-1)).toMatchObject({ author_role: 'operator', text: '审核通过：问题已处理' });
  }, 120_000);
});
