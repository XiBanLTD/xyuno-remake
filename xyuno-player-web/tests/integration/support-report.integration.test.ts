// 1-6 客服与举报 × 真实本地 v1 Client（Client 与 Business 分进程、案卷归档开启）：
// 客服工单（含 /assets 上传后传 asset_*）与举报形成 Business 工单，决定经内部命令交给 Client 执行，玩家端读到结果。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { notificationPages } from '../../apps/player-web/src/services/notification-pages';
import { acting, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let alice: Awaited<ReturnType<typeof registerPlayer>>, bob: Awaited<ReturnType<typeof registerPlayer>>;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = (player: typeof alice) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
beforeAll(async () => {
  client = await startClient('player_support', { business: true });
  alice = await registerPlayer(client, 'alice');
  bob = await registerPlayer(client, 'bob');
  const flow = async (source: string, domain: string, actions: string[]) => {
    const created = await client.admin('POST', 'workflows', { tenant_id: 'tenant-a', source, domain, config: { name: source, reviewers: ['operator-root'], actions, reasons: ['复核'], checks: [] } });
    await client.admin('POST', 'workflows/' + created.id + '/publish', { revision: created.revision });
  };
  await flow('support', 'support', ['resolve']);
  await flow('report', 'report', ['none', 'hide', 'suspend', 'hide_suspend']);
}, 180_000);
/** 1×1 PNG，玩家端的图片上传（POST /assets）接受并转成 webp。 */
const png = () => new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))], 'shot.png', { type: 'image/png' });
const order = async (source: string, caseId: string) => {
  const row = (await client.admin('GET', 'work-orders?limit=100&source=' + source)).items.find((item: any) => item.case_id === caseId);
  expect(row).toBeTruthy();
  return client.admin('GET', 'work-orders/' + row.id);
};
const decide = async (source: string, caseId: string, decision: Record<string, unknown>) => {
  const current = await order(source, caseId);
  return client.admin('POST', 'work-orders/' + current.id + '/decide', { revision: current.revision, ...decision });
};
/** 玩家端读系统通知的方式（按类别翻页）。 */
const systemEvents = async (player: typeof alice) => {
  const actor = as(player);
  return (await notificationPages(path => actor.read(path), 'system', undefined, '', () => true))!.items as any[];
};
const unread = async (player: typeof alice) => (await as(player).read('/social/inbox?view=summary')).unread;
describe('客服工单', () => {
  let ticket: any, image: { id: string };
  test('上传图片后以 asset_* 提交工单，同键重放只生成一张；v1 不认的字段被拒', async () => {
    const a = await alice.as();
    image = await a.api.imageUpload(png());
    expect(image.id).toMatch(/^asset_/);
    const body = { subject: '无法发布作品', text: '提交审核后一直没有结果。', attachments: [image.id], page: '/discover', viewport: '390×844', diagnostics: { app: 'player-web', recorded: 0, codes: [] } };
    const actor = as(alice);
    ticket = await actor.write('/support/tickets', 'POST', body, 'ticket-key-1');
    expect(ticket).toMatchObject({ subject: '无法发布作品', status: 'open' });
    expect((await actor.write('/support/tickets', 'POST', body, 'ticket-key-1')).id).toBe(ticket.id);
    expect((await actor.list('/support/tickets')).filter((row: any) => row.subject === '无法发布作品')).toHaveLength(1);
    // V4 的 conversation_id、card_snapshot、charge_entry_id 在 v1 是未知字段，所以玩家端不发送；页面、视口与诊断摘要（批 4）是已知字段。
    for (const extra of [{ conversation_id: 'c1' }, { card_snapshot: {} }, { charge_entry_id: 'x' }]) {
      expect((await failure(() => actor.write('/support/tickets', 'POST', { ...body, ...extra }, crypto.randomUUID())))?.code).toBe('unknown_field');
    }
    expect((await failure(() => actor.write('/support/tickets', 'POST', { ...body, attachments: ['not-an-asset'] }, crypto.randomUUID())))?.code).toBe('invalid_attachments');
    expect((await failure(() => actor.write('/support/tickets', 'POST', { ...body, attachments: Array(7).fill(image.id) }, crypto.randomUUID())))?.code).toBe('invalid_attachments');
  }, 120_000);
  test('玩家端读详情：消息带附件，GET 带 known_version 查询不报错；附件可由本人读取，他人读不到', async () => {
    const actor = as(alice);
    const detail = await actor.read('/support/tickets/' + ticket.id + '?known_version=x&message_limit=50');
    // 工单的上下文来自玩家端随工单发送的 page、viewport、diagnostics。
    expect(detail.messages[0].context).toMatchObject({ page: '/discover', viewport: '390×844', diagnostics: { app: 'player-web' } });
    expect(detail.messages.map((message: any) => [message.author_role, message.text, message.attachments])).toEqual([['user', '提交审核后一直没有结果。', [image.id]]]);
    await alice.as();
    const own = await fetch('/webapp2/api/v1/assets/' + image.id + '/content');
    expect([own.status, own.headers.get('content-type')]).toEqual([200, 'image/webp']);
    await bob.as();
    expect((await fetch('/webapp2/api/v1/assets/' + image.id + '/content')).status).toBe(404);
    // 附件按消息核权读取：工单号与消息号都对才给，签名地址与字节两种读法同一规则。
    const messageId = detail.messages[0].id;
    const query = (ticketId: string, message: string) => new URLSearchParams({ ticket_id: ticketId, message_id: message });
    // alice.as() 重新安装会话，之前取得的客户端作废，所以用它返回的新客户端。
    const reopened = (await alice.as()).business;
    const signed = await reopened.read('/support/attachments/' + image.id + '?' + query(ticket.id, messageId));
    expect(signed).toMatchObject({ id: image.id });
    expect(typeof signed.url).toBe('string');
    const bytes = await fetch('/webapp2/api/v1/support/attachments/' + image.id + '?' + query(ticket.id, messageId) + '&content=1');
    expect([bytes.status, bytes.headers.get('content-type')]).toEqual([200, 'image/webp']);
    expect((await failure(() => reopened.read('/support/attachments/' + image.id + '?' + query(ticket.id, 'message_nope'))))?.status).toBe(404);
    expect((await failure(() => reopened.read('/support/attachments/' + image.id)))?.status).toBe(404);
    expect((await fetch('/webapp2/api/v1/support/attachments/' + image.id + '?' + query(ticket.id, 'message_nope') + '&content=1')).status).toBe(404);
    await bob.as();
    expect((await failure(() => as(bob).read('/support/attachments/' + image.id + '?' + query(ticket.id, messageId))))?.status).toBe(404);
    expect((await fetch('/webapp2/api/v1/support/attachments/' + image.id + '?' + query(ticket.id, messageId) + '&content=1')).status).toBe(404);
    expect((await failure(() => as(bob).read('/support/tickets/' + ticket.id)))?.status).toBe(404);
    expect((await failure(() => as(bob).write('/support/tickets/' + ticket.id + '/messages', 'POST', { text: '越权' }, crypto.randomUUID())))?.status).toBe(404);
    expect((await as(bob).list('/support/tickets')).map((row: any) => row.id)).not.toContain(ticket.id);
  }, 120_000);
  test('Business 出现客服工单，运营回复后玩家端读到回复并收到系统通知', async () => {
    const created = await order('support', ticket.id);
    expect(created).toMatchObject({ domain: 'support', state: 'assigned', tenant_id: 'tenant-a' });
    const admin = await client.admin('GET', 'tickets/' + ticket.id);
    expect(admin.messages[0].attachments).toEqual([image.id]);
    const before = (await unread(alice)).system;
    await client.admin('POST', 'tickets/' + ticket.id + '/messages', { text: '已收到，正在核实。' });
    const detail = await as(alice).read('/support/tickets/' + ticket.id);
    expect(detail.messages.map((message: any) => [message.author_role, message.text])).toEqual([['user', '提交审核后一直没有结果。'], ['operator', '已收到，正在核实。']]);
    expect((await unread(alice)).system).toBe(before + 1);
    const event = (await systemEvents(alice)).find(row => row.kind === 'support_reply');
    expect(event).toMatchObject({ kind: 'support_reply', resource_id: ticket.id });
  }, 120_000);
  test('Business 决定后，Client 关闭工单并留下结论，玩家端读到最终状态', async () => {
    const done = await decide('support', ticket.id, { conclusion: 'approved', reason: '问题已处理' });
    expect(done.state).toBe('completed');
    const detail = await as(alice).read('/support/tickets/' + ticket.id);
    expect(detail.status).toBe('closed');
    expect(detail.messages.at(-1)).toMatchObject({ author_role: 'operator', text: '审核通过：问题已处理' });
    // 已关闭的工单不能直接回复；玩家重新打开后可以继续，玩家端的"关闭"与"重新打开"都是 PATCH status。
    const closed = await failure(() => as(alice).write('/support/tickets/' + ticket.id + '/messages', 'POST', { text: '还有问题' }, crypto.randomUUID()));
    expect([closed?.status, closed?.code]).toEqual([409, 'ticket_closed']);
    expect((await as(alice).write('/support/tickets/' + ticket.id, 'PATCH', { status: 'open' }, crypto.randomUUID())).status).toBe('open');
    await as(alice).write('/support/tickets/' + ticket.id + '/messages', 'POST', { text: '还有问题', attachments: [image.id] }, crypto.randomUUID());
    expect((await as(alice).read('/support/tickets/' + ticket.id)).messages.at(-1)).toMatchObject({ author_role: 'user', text: '还有问题', attachments: [image.id] });
  }, 120_000);
  test('工单列表按游标翻页读完，不重复不遗漏', async () => {
    const actor = as(alice);
    for (let i = 0; i < 4; i++) await actor.write('/support/tickets', 'POST', { subject: '翻页' + i, text: '内容' }, crypto.randomUUID());
    const seen: string[] = [];
    let cursor = '';
    for (let page = 0; page < 10; page++) {
      const result = await actor.read('/support/tickets?limit=2' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
      seen.push(...result.items.map((row: any) => row.id));
      if (!result.next_cursor) break;
      cursor = result.next_cursor;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  }, 120_000);
});
describe('举报', () => {
  let post: any, other: any;
  test('举报动态与账号形成 Business 举报工单；字段与目标按 v1 校验', async () => {
    post = await as(alice).write('/social/posts', 'POST', { text: '需要被核实的动态', visibility: 'public' });
    other = await as(alice).write('/social/posts', 'POST', { text: '没有问题的动态', visibility: 'public' });
    const actor = as(bob);
    const report = await actor.write('/reports', 'POST', { target_type: 'post', target_id: post.id, reason: '内容不当' }, crypto.randomUUID());
    expect(report).toMatchObject({ target_type: 'post', target_id: post.id, status: 'open' });
    const flagged = await order('report', report.id);
    expect(flagged).toMatchObject({ domain: 'report', state: 'assigned', tenant_id: 'tenant-a' });
    expect((await actor.list('/reports')).find((row: any) => row.id === report.id)).toMatchObject({ status: 'open', resolution: '' });
    expect((await failure(() => actor.write('/reports', 'POST', { target_type: 'post', target_id: post.id, reason: '内容不当', extra: 1 }, crypto.randomUUID())))?.code).toBe('unknown_field');
    expect((await failure(() => actor.write('/reports', 'POST', { target_type: 'post', target_id: 'missing', reason: 'x' }, crypto.randomUUID())))?.status).toBe(404);
    expect((await failure(() => actor.write('/reports', 'POST', { target_type: 'work', target_id: post.id, reason: 'x' }, crypto.randomUUID())))?.status).toBe(400);
    // 其他人看不到这条举报。
    expect((await as(alice).list('/reports')).map((row: any) => row.id)).not.toContain(report.id);
    post.report = report;
  }, 120_000);
  test('决定"成立并隐藏"：Client 隐藏动态，举报人读到处理结果与通知', async () => {
    const done = await decide('report', post.report.id, { conclusion: 'upheld', action: 'hide', reason: '内容不当，已隐藏' });
    expect(done.state).toBe('completed');
    expect((await as(bob).list('/social/posts')).map((row: any) => row.id)).not.toContain(post.id);
    expect((await as(alice).list('/social/posts')).map((row: any) => row.id)).not.toContain(post.id);
    expect((await as(bob).list('/reports')).find((row: any) => row.id === post.report.id)).toMatchObject({ status: 'resolved', resolution: '内容不当，已隐藏' });
    const event = (await systemEvents(bob)).find(row => row.kind === 'report_resolved');
    expect(event?.payload).toMatchObject({ resolution: '内容不当，已隐藏', conclusion: 'upheld' });
  }, 120_000);
  test('决定"不成立"：动态保持可见，举报标为已处理', async () => {
    const report = await as(bob).write('/reports', 'POST', { target_type: 'post', target_id: other.id, reason: '看着不舒服' }, crypto.randomUUID());
    const done = await decide('report', report.id, { conclusion: 'dismissed', action: 'none', reason: '未发现问题' });
    expect(done.state).toBe('completed');
    expect((await as(bob).list('/social/posts')).map((row: any) => row.id)).toContain(other.id);
    expect((await as(bob).list('/reports')).find((row: any) => row.id === report.id)).toMatchObject({ status: 'resolved', resolution: '未发现问题' });
    // 举报不成立时不能附带处罚。
    const another = await as(bob).write('/reports', 'POST', { target_type: 'account', target_id: alice.session.account_id, reason: '骚扰' }, crypto.randomUUID());
    const current = await order('report', another.id);
    await client.admin('POST', 'work-orders/' + current.id + '/decide', { revision: current.revision, conclusion: 'dismissed', action: 'suspend', reason: 'x' }, { status: 400, code: 'invalid_action' });
    expect((await order('report', another.id)).state).toBe('assigned');
  }, 120_000);
});
