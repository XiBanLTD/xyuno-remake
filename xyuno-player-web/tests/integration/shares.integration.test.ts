// C8 选段分享（真实 Client）：同一个 Idempotency-Key 重放返回同一条链接；撤回后再用原键不会新建；持链接的人能读，撤回后读不到。
import { beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { acting, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let alice: Awaited<ReturnType<typeof registerPlayer>>, bob: Awaited<ReturnType<typeof registerPlayer>>;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = (player: typeof alice) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
let conversation: any, messageIds: string[];
beforeAll(async () => {
  const client = await startClient('player_shares');
  alice = await registerPlayer(client, 'alice');
  bob = await registerPlayer(client, 'bob');
  const work = await as(alice).write('/works', 'POST', { kind: 'character', name: '分享角色', content: { identity: '温和', opening: '你好，旅人。' } }, randomUUID());
  conversation = await as(alice).write('/conversations', 'POST', { work_id: work.id }, randomUUID());
  messageIds = ((await as(alice).read('/conversations/' + conversation.id + '/messages')).items as any[]).map(item => item.id);
}, 180_000);
describe('选段分享', () => {
  const key = randomUUID();
  let share: any;
  test('同一个键两次创建返回同一条链接，只保存选中的消息', async () => {
    const body = { title: '开场', message_ids: messageIds };
    share = await as(alice).write('/conversations/' + conversation.id + '/shares', 'POST', body, key);
    expect(share.id).toMatch(/^share_/);
    const again = await as(alice).write('/conversations/' + conversation.id + '/shares', 'POST', body, key);
    expect(again.id).toBe(share.id);
    expect((await as(alice).read('/conversations/' + conversation.id + '/shares')).items.map((item: any) => item.id)).toEqual([share.id]);
    // 持链接的人能读；消息只有角色与正文。
    const read = await as(bob).read('/shares/' + share.id);
    expect(read).toMatchObject({ id: share.id, title: '开场', owned: false });
    expect(read.messages.map((message: any) => message.text)).toEqual(['你好，旅人。']);
  }, 120_000);
  test('只有创建者能撤回；撤回后链接失效，用原键再提交不新建', async () => {
    expect((await failure(() => as(bob).write('/shares/' + share.id, 'DELETE', {}, randomUUID())))?.status).toBe(404);
    expect(await as(alice).write('/shares/' + share.id, 'DELETE', {}, randomUUID())).toMatchObject({ id: share.id, deleted: true });
    expect((await failure(() => as(bob).read('/shares/' + share.id)))?.status).toBe(404);
    expect((await as(alice).read('/conversations/' + conversation.id + '/shares')).items).toEqual([]);
    const replay = await as(alice).write('/conversations/' + conversation.id + '/shares', 'POST', { title: '开场', message_ids: messageIds }, key);
    expect(replay.id).toBe(share.id);
    expect((await as(alice).read('/conversations/' + conversation.id + '/shares')).items).toEqual([]);
    expect((await failure(() => as(bob).read('/shares/' + share.id)))?.status).toBe(404);
  }, 120_000);
  test('别人的会话不能分享；消息要在这场会话里', async () => {
    expect((await failure(() => as(bob).write('/conversations/' + conversation.id + '/shares', 'POST', { message_ids: messageIds }, randomUUID())))?.status).toBe(404);
    expect((await failure(() => as(alice).write('/conversations/' + conversation.id + '/shares', 'POST', { message_ids: ['msg_none'] }, randomUUID())))?.status).toBe(404);
  }, 120_000);
});
