// 1-6 社群 × 真实本地 v1 Client：关注与好友、动态与评论、私信与群聊、互动消息（按类别已读）、玩家端对 v1 分类与未读的适配。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { notificationPages, v1EventCategory } from '../../apps/player-web/src/services/notification-pages';
import { v1UnreadCounts, v1UnreadProbe } from '../../apps/player-web/src/services/v1-unread';
import { acting, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let alice: Awaited<ReturnType<typeof registerPlayer>>, bob: Awaited<ReturnType<typeof registerPlayer>>, carol: Awaited<ReturnType<typeof registerPlayer>>;
beforeAll(async () => {
  client = await startClient('player_community');
  alice = await registerPlayer(client, 'alice');
  bob = await registerPlayer(client, 'bob');
  carol = await registerPlayer(client, 'carol');
}, 120_000);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = async (player: typeof alice) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
/** 玩家端读互动消息未读数的方式：收件箱的 likes、system，加上评论与关注各读一条事件。 */
const unread = async (player: typeof alice) => {
  const business = await as(player);
  const inbox = await business.read('/social/inbox?view=summary');
  const [comments, follows] = await Promise.all(['comments', 'follows'].map(category => business.read(v1UnreadProbe(category))));
  return v1UnreadCounts(inbox.unread, comments, follows);
};
let post: any;
describe('关注与好友', () => {
  test('关注、取消关注；好友申请由对方接受', async () => {
    const a = await as(alice);
    const follow = await a.write('/social/relations', 'POST', { target_id: bob.session.account_id, kind: 'follow' });
    expect(follow).toMatchObject({ kind: 'follow', status: 'active' });
    expect((await a.read('/social/relations')).items.some((row: any) => row.id === follow.id)).toBe(true);
    await a.write('/social/relations/' + follow.id, 'DELETE', {});
    expect((await a.read('/social/relations')).items.some((row: any) => row.id === follow.id)).toBe(false);
    await a.write('/social/relations', 'POST', { target_id: bob.session.account_id, kind: 'follow' });
    const request = await a.write('/social/relations', 'POST', { target_id: bob.session.account_id, kind: 'friend_request' });
    expect(request.status).toBe('pending');
    const direct = await failure(() => a.write('/social/threads', 'POST', { kind: 'direct', member_ids: [bob.session.account_id], title: '' }));
    expect([direct?.status, direct?.code]).toEqual([403, 'friend_required']);
    const accepted = await (await as(bob)).write('/social/friends/' + request.id + '/accept', 'POST', {});
    expect(accepted.status).toBe('accepted');
  }, 120_000);
});
describe('互动消息：玩家端的 v1 分类与未读', () => {
  test('玩家端的"赞""收藏与关注""评论"分类映射到 v1 的 likes、follows、comments', async () => {
    expect([v1EventCategory('like'), v1EventCategory('collection_follow'), v1EventCategory('comments'), v1EventCategory('system')]).toEqual(['likes', 'follows', 'comments', 'system']);
    const b = await as(bob);
    // 玩家端翻页读取：每个映射后的分类 v1 都认。
    for (const category of ['like', 'collection_follow', 'comments', 'system']) {
      const page = await notificationPages(path => b.read(path.replace('/api/v1', '')), category, undefined, '', () => true);
      expect(page).toBeTruthy();
    }
    const follows = await notificationPages(path => b.read(path), 'collection_follow', undefined, '', () => true);
    expect(follows!.items.map((row: any) => row.kind).sort()).toEqual(['follow', 'follow', 'friend_request']);
    // V4 的原始分类名 v1 拒绝，说明映射是必须的。
    expect((await failure(() => b.read('/social/events?category=collection_follow')))?.code).toBe('invalid_field');
  }, 120_000);
  test('未读数：关注与好友申请计入"收藏与关注"，按类别已读后清零', async () => {
    const counts = await unread(bob);
    expect(Object.values(counts).every(n => Number.isSafeInteger(n))).toBe(true);
    expect(counts).toMatchObject({ follows: 3, collection: 3, discussion: 0, like: 0, system: 0 });
    const b = await as(bob);
    const page = await b.read('/social/events?category=follows&limit=30');
    // 玩家端的"已读"：已读到本页已显示的最大序号（v1 没有逐条已读）。
    const through = page.items.map((row: any) => row.seq).reduce((top: string, value: string) => BigInt(value) > BigInt(top) ? value : top);
    await b.write('/social/events/read', 'POST', { category: v1EventCategory('collection_follow'), through_seq: through });
    expect(await unread(bob)).toMatchObject({ follows: 0, collection: 0 });
    // 逐条已读的接口 v1 没有，玩家端不再调用。
    expect((await failure(() => b.write('/social/events/read-items', 'POST', { category: 'follows', seqs: [through] })))?.status).toBe(404);
  }, 120_000);
});
describe('动态与评论', () => {
  test('发布、列表、点赞、评论（带提及）、删除', async () => {
    const a = await as(alice);
    post = await a.write('/social/posts', 'POST', { text: '雨夜的第一条动态', visibility: 'public' });
    expect(post).toMatchObject({ text: '雨夜的第一条动态', status: 'active' });
    const b = await as(bob);
    expect((await b.read('/social/posts')).items.map((row: any) => row.id)).toContain(post.id);
    expect(await b.write('/social/posts/' + post.id + '/like', 'POST', { liked: true })).toMatchObject({ liked: true, count: 1 });
    const comment = await b.write('/social/posts/' + post.id + '/comments', 'POST', { text: '路过', mentions: [] });
    expect((await b.read('/social/posts/' + post.id + '/comments')).items.map((row: any) => row.id)).toContain(comment.id);
    // 作者的互动消息：评论进 comments，赞进 likes；未读由玩家端的适配函数读出。
    const counts = await unread(alice);
    expect(counts).toMatchObject({ discussion: 1, like: 1 });
    const likes = await notificationPages(path => a.read(path), 'like', undefined, '', () => true);
    expect(likes!.items.map((row: any) => row.kind)).toEqual(['like']);
    expect((await failure(() => (async () => b.write('/social/comments/' + comment.id, 'DELETE', {}))()))).toBeUndefined();
    expect((await failure(() => a.write('/social/posts/' + post.id, 'DELETE', {}))) ).toBeUndefined();
    expect((await a.read('/social/posts')).items.map((row: any) => row.id)).not.toContain(post.id);
  }, 120_000);
  test('他人的动态不能删除', async () => {
    const created = await (await as(alice)).write('/social/posts', 'POST', { text: '另一条', visibility: 'public' });
    expect((await failure(async () => (await as(bob)).write('/social/posts/' + created.id, 'DELETE', {})))?.status).toBe(404);
  }, 120_000);
});
describe('私信与群聊', () => {
  let thread: any;
  test('好友之间的私信：发送、读取、已读回执、未读数', async () => {
    const a = await as(alice);
    thread = await a.write('/social/threads', 'POST', { kind: 'direct', member_ids: [bob.session.account_id], title: '' });
    const sent = await a.write('/social/threads/' + thread.id + '/messages', 'POST', { text: '晚上好' });
    expect(sent.text).toBe('晚上好');
    const b = await as(bob);
    const inbox = await b.read('/social/inbox?view=summary');
    const row = inbox.threads.items.find((item: any) => item.id === thread.id);
    expect(row.unread_count).toBe(1);
    const messages = await b.read('/social/threads/' + thread.id + '/messages');
    expect(messages.items.map((item: any) => item.text)).toEqual(['晚上好']);
    await b.write('/social/threads/' + thread.id + '/read', 'POST', { through_seq: Math.max(...messages.items.map((item: any) => Number(item.seq))) });
    expect((await b.read('/social/inbox?view=summary')).threads.items.find((item: any) => item.id === thread.id).unread_count).toBe(0);
  }, 120_000);
  test('群聊：建群、改名、加人、退群；非成员读不到', async () => {
    const a = await as(alice);
    const group = await a.write('/social/threads', 'POST', { kind: 'group', member_ids: [bob.session.account_id], title: '读书会' });
    expect(group.title).toBe('读书会');
    expect((await a.write('/social/threads/' + group.id, 'PATCH', { title: '夜读会' })).title).toBe('夜读会');
    expect((await failure(async () => (await as(carol)).read('/social/threads/' + group.id)))?.status).toBe(404);
    expect((await failure(async () => (await as(carol)).read('/social/threads/' + thread.id + '/messages')))?.status).toBe(404);
    await a.write('/social/threads/' + group.id + '/messages', 'POST', { text: '大家好' });
    expect((await (await as(bob)).read('/social/threads/' + group.id + '/messages')).items.map((item: any) => item.text)).toEqual(['大家好']);
  }, 120_000);
  test('拉黑后对方不能再发私信', async () => {
    const a = await as(alice);
    await a.write('/social/relations', 'POST', { target_id: bob.session.account_id, kind: 'block' });
    const rejected = await failure(async () => (await as(bob)).write('/social/threads/' + thread.id + '/messages', 'POST', { text: '还在吗' }));
    expect(rejected?.status).toBeGreaterThanOrEqual(400);
    expect(rejected?.status).toBeLessThan(500);
  }, 120_000);
});
describe('R7：线程多的账号读收件箱', () => {
  test('100 个线程时收件箱首屏在 3 秒内返回，只给第一页并带游标', async () => {
    const dave = await registerPlayer(client, 'dave');
    const erin = await registerPlayer(client, 'erin');
    const owner = await as(erin);
    const request = await owner.write('/social/relations', 'POST', { target_id: dave.session.account_id, kind: 'friend_request' });
    await (await as(dave)).write('/social/friends/' + request.id + '/accept', 'POST', {});
    for (let i = 0; i < 100; i++) {
      const thread = await owner.write('/social/threads', 'POST', { kind: 'group', member_ids: [dave.session.account_id], title: '群' + i });
      await owner.write('/social/threads/' + thread.id + '/messages', 'POST', { text: '消息' + i });
    }
    const reader = await as(dave);
    const started = performance.now();
    const inbox = await reader.read('/social/inbox?view=summary');
    const elapsed = performance.now() - started;
    console.log('R7 inbox 100 threads ms=', Math.round(elapsed), 'items=', inbox.threads.items.length, 'next=', Boolean(inbox.threads.next_cursor));
    expect(inbox.threads.items).toHaveLength(30);
    expect(inbox.threads.next_cursor).toBeTruthy();
    expect(inbox.unread.system).toBeDefined();
    expect(elapsed).toBeLessThan(3000);
  }, 180_000);
});
