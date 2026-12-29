// 1-4 浏览与作品 × 真实本地 v1 Client：发现页参数、作品创建与编辑、送审形成 Business 工单、审核决定后的发布状态、评论适配。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { roleContent } from '../../packages/web-shared/src/services/role-content';
import { catalogQuery } from '../../apps/player-web/src/services/catalog-query';
import { adaptCommentPage, deletePath, listPath, listQuery, submitBody } from '../../apps/player-web/src/services/v1-comments';
import { creatorStatuses } from '../../apps/player-web/src/services/creator-publication';
import { registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let author: Awaited<ReturnType<typeof registerPlayer>>;
let reader: Awaited<ReturnType<typeof registerPlayer>>;
beforeAll(async () => {
  client = await startClient('player_browse');
  author = await registerPlayer(client, 'author');
  reader = await registerPlayer(client, 'reader');
}, 120_000);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const admin = (method: string, path: string, body?: unknown, route?: string) => client.fixture.call(method, path, body, { actor: 'root', route: route ?? path.split('?')[0] });
const card = (name: string, extra: Record<string, unknown> = {}) => ({
  kind: 'character', name, content: { identity: '三十四岁的钟表匠', personality: '话短、克制', opening: '雨夜，店门被推开。', introduction: name + '的简介', subtitle: '副标题', tags: ['甜宠'], categories: ['原创'], ...extra },
});
const discover = { family: 'discovery', sort: 'recommend', kind: 'role', query: '', category: '全部', topic: '全部分类', filters: {} as Record<string, string>, filterKeys: ['orientation', 'preference', 'gameplay', 'world', 'recommended'] };
const catalog = async (business: typeof author.business, params: URLSearchParams) => (await business.read('/catalog/works?' + params)) as { items: Array<{ id: string; name: string; content: Record<string, unknown> }>; next_cursor: string | null };
describe('创建、编辑与送审', () => {
  let work: any;
  let publication: any;
  test('创建角色卡与剧本，旧 revision 的编辑返回冲突', async () => {
    const { business } = await author.as();
    work = await business.write('/works', 'POST', card('雨夜钟表匠'));
    const story = await business.write('/works', 'POST', { kind: 'story', name: '雨夜故事', content: { introduction: '一个故事', opening: '开篇', chapters: [{ id: 'c1', title: '一', text: '正文' }] } });
    expect((await business.read('/works/' + story.id)).kind).toBe('story');
    const edited = await business.write('/works/' + work.id, 'PATCH', { revision: work.revision, name: '雨夜钟表匠·改' });
    expect(edited.revision).toBe(work.revision + 1);
    const stale = await failure(() => business.write('/works/' + work.id, 'PATCH', { revision: work.revision, name: '冲突' }));
    expect([stale?.status, stale?.code]).toEqual([409, 'revision_conflict']);
    work = edited;
  }, 120_000);
  test('他人读写这张卡得到 404', async () => {
    const { business } = await reader.as();
    expect((await failure(() => business.read('/works/' + work.id)))?.status).toBe(404);
    expect((await failure(() => business.write('/works/' + work.id, 'PATCH', { revision: work.revision, name: '越权' })))?.status).toBe(404);
  }, 120_000);
  test('送审：作品仍是私有，Business 出现待审工单，读者的目录里还看不到', async () => {
    const { business } = await author.as();
    publication = await business.write('/publications', 'POST', { work_id: work.id, visibility: 'public' });
    expect(publication).toMatchObject({ review_status: 'pending', requested_visibility: 'public', visibility: 'private' });
    const reviews = (await business.read('/creator/reviews')).items;
    expect(reviews.find((row: any) => row.id === publication.review_id)).toMatchObject({ status: 'pending', work_id: work.id });
    const queue = await admin('GET', '/admin/v1/product/reviews');
    expect(queue.items.find((row: any) => row.id === publication.review_id)).toMatchObject({ status: 'pending', work_id: work.id, requested_visibility: 'public' });
    const detail = await admin('GET', '/admin/v1/product/reviews/' + publication.review_id, undefined, '/admin/v1/product/reviews/:id');
    expect(detail.snapshot.name).toBe('雨夜钟表匠·改');
    const seen = await catalog((await reader.as()).business, catalogQuery({ ...discover, sort: 'new' }));
    expect(seen.items.some(item => item.id === publication.id)).toBe(false);
    const pubs = (await (await author.as()).business.read('/publications?view=directory')).items;
    const status = creatorStatuses(new Map([['front', work]]), pubs, reviews);
    expect(status.front).toBe('pending');
  }, 120_000);
  test('审核通过后发布状态变化，读者按发现页的参数读到这张卡', async () => {
    const decision = await admin('POST', '/admin/v1/product/reviews/' + publication.review_id + '/decision', { status: 'approved', age_rating: 'general' }, '/admin/v1/product/reviews/:id/decision');
    expect(decision.status).toBe('approved');
    const { business } = await author.as();
    const pubs = (await business.read('/publications?view=directory')).items;
    const reviews = (await business.read('/creator/reviews')).items;
    expect(pubs.find((row: any) => row.id === publication.id)).toMatchObject({ visibility: 'public', moderation_status: 'approved' });
    expect(creatorStatuses(new Map([['front', work]]), pubs, reviews).front).toBe('approved');
    const reading = await reader.as();
    for (const input of [
      discover, { ...discover, sort: 'new' }, { ...discover, family: 'feed' }, { ...discover, query: '钟表' }, { ...discover, category: '甜宠' }, { ...discover, topic: '原创' },
      { ...discover, filters: { recommended: '甜宠' } },
    ]) {
      const page = await catalog(reading.business, catalogQuery(input));
      expect(page.items.map(item => item.id)).toContain(publication.id);
    }
    const hit = (await catalog(reading.business, catalogQuery(discover))).items.find(item => item.id === publication.id)!;
    expect(hit.content).toMatchObject({ introduction: '雨夜钟表匠·改'.replace('·改', '') + '的简介', subtitle: '副标题', tags: ['甜宠'] });
    expect(await catalog(reading.business, catalogQuery({ ...discover, query: '不存在的名字' }))).toMatchObject({ items: [] });
  }, 120_000);
  test('发现页的请求不含 v1 不支持的参数，v1 对 random 与 seed 的排序返回 400', async () => {
    for (const input of [discover, { ...discover, sort: 'new' }, { ...discover, family: 'feed' }, { ...discover, filters: { orientation: 'BG', world: '近代现代' }, cursor: 'c.x' }]) {
      const params = catalogQuery(input);
      expect(params.get('sort')).toMatch(/^(new|recommend|published)$/);
      expect(params.has('seed')).toBe(false);
      expect(params.has('following')).toBe(false);
    }
    const { business } = await reader.as();
    const rejected = await failure(() => business.read('/catalog/works?limit=20&kind=character&sort=random&seed=42&view=card'));
    expect([rejected?.status, rejected?.code]).toEqual([400, 'invalid_field']);
  }, 120_000);
  test('游标分页：两张卡逐页读完，不重复不遗漏；排序值与游标不匹配被拒绝', async () => {
    const { business } = await author.as();
    const second = await business.write('/works', 'POST', card('第二张'));
    const pub2 = await business.write('/publications', 'POST', { work_id: second.id, visibility: 'public' });
    await admin('POST', '/admin/v1/product/reviews/' + pub2.review_id + '/decision', { status: 'approved', age_rating: 'general' }, '/admin/v1/product/reviews/:id/decision');
    const reading = (await reader.as()).business;
    for (const sort of ['recommend', 'new']) {
      const seen: string[] = [];
      let cursor = '';
      for (let pages = 0; pages < 5; pages++) {
        const params = catalogQuery({ ...discover, sort, cursor });
        params.set('limit', '1');
        const page = await catalog(reading, params);
        seen.push(...page.items.map(item => item.id));
        if (!page.next_cursor) break;
        cursor = page.next_cursor;
      }
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual(expect.arrayContaining([publication.id, pub2.id]));
    }
    const params = catalogQuery({ ...discover, sort: 'recommend' }); params.set('limit', '1');
    const first = await catalog(reading, params);
    const mismatch = catalogQuery({ ...discover, sort: 'new', cursor: first.next_cursor! });
    expect((await failure(() => reading.read('/catalog/works?' + mismatch)))?.code).toBe('invalid_pagination');
  }, 120_000);
  test('审核未通过：状态为 rejected，目录里没有这张卡', async () => {
    const { business } = await author.as();
    const rejectedWork = await business.write('/works', 'POST', card('未通过的卡'));
    const submitted = await business.write('/publications', 'POST', { work_id: rejectedWork.id, visibility: 'public' });
    await admin('POST', '/admin/v1/product/reviews/' + submitted.review_id + '/decision', { status: 'rejected', reason: '内容不合规' }, '/admin/v1/product/reviews/:id/decision');
    const reviews = (await business.read('/creator/reviews')).items;
    expect(reviews.find((row: any) => row.id === submitted.review_id)).toMatchObject({ status: 'rejected', reason: '内容不合规' });
    const pubs = (await business.read('/publications?view=directory')).items;
    expect(creatorStatuses(new Map([['front', rejectedWork]]), pubs, reviews).front).toBe('rejected');
    const page = await catalog((await reader.as()).business, catalogQuery({ ...discover, query: '未通过' }));
    expect(page.items).toEqual([]);
  }, 120_000);
  test('更新已发布的作品需要重新审核，审核前读者看到的仍是上一版', async () => {
    const { business } = await author.as();
    const current = await business.read('/works/' + work.id);
    const edited = await business.write('/works/' + work.id, 'PATCH', { revision: current.revision, content: { ...current.content, introduction: '新简介' } });
    const pubs = (await business.read('/publications?view=directory')).items;
    const target = pubs.find((row: any) => row.id === publication.id);
    const refreshed = await business.write('/publications/' + publication.id, 'PATCH', { revision: target.revision, visibility: 'public', refresh_content: true });
    expect(refreshed.review_status).toBe('pending');
    const reading = (await reader.as()).business;
    const before = (await catalog(reading, catalogQuery(discover))).items.find(item => item.id === publication.id)!;
    expect(before.content.introduction).toBe('雨夜钟表匠的简介');
    await admin('POST', '/admin/v1/product/reviews/' + refreshed.review_id + '/decision', { status: 'approved', age_rating: 'general' }, '/admin/v1/product/reviews/:id/decision');
    const after = (await catalog(reading, catalogQuery(discover))).items.find(item => item.id === publication.id)!;
    expect(after.content.introduction).toBe('新简介');
    expect(edited.revision).toBeGreaterThan(current.revision);
  }, 120_000);
});
describe('作品详情与互动', () => {
  test('详情、互动状态、点赞与作者页', async () => {
    const pubs = (await (await author.as()).business.read('/publications?view=directory')).items;
    const publication = pubs.find((row: any) => row.visibility === 'public');
    const { business } = await reader.as();
    const view = await business.read('/catalog/works/' + publication.id + '/view');
    expect(view.publication).toMatchObject({ id: publication.id, kind: 'character' });
    expect(view.interaction).toBeTruthy();
    const liked = await business.write('/catalog/works/' + publication.id + '/like', 'POST', { liked: true });
    expect(liked).toMatchObject({ liked: true });
    expect((await business.read('/catalog/works/' + publication.id + '/interaction')).liked).toBe(true);
    const profile = await business.read('/authors/' + author.session.account_id + '?publications=0');
    expect(profile).toMatchObject({ id: author.session.account_id });
    expect('publications' in profile).toBe(false);
    expect((await business.read('/authors/' + author.session.account_id + '?view=card')).publications.items.length).toBeGreaterThan(0);
  }, 120_000);
  test('评论走 /catalog/works/:id/comments，列表适配为玩家端的评论行，只有本人能删除', async () => {
    const pubs = (await (await author.as()).business.read('/publications?view=directory')).items;
    const publication = pubs.find((row: any) => row.visibility === 'public');
    const asReader = await reader.as();
    const readerId = asReader.session.account_id;
    const post = async (text: string) => asReader.business.write(listPath(publication.id).replace('/api/v1', ''), 'POST', submitBody(text));
    const first = await post('第一条评论');
    await post('第二条评论');
    const page = adaptCommentPage(await asReader.business.read(listPath(publication.id).replace('/api/v1', '') + '?' + listQuery()), readerId);
    expect(page.items.map(item => item.body).sort()).toEqual(['第一条评论', '第二条评论']);
    expect(page.items.every(item => item.can_delete && item.replies === 0 && item.like_count === 0)).toBe(true);
    const asAuthor = await author.as();
    const seenByAuthor = adaptCommentPage(await asAuthor.business.read(listPath(publication.id).replace('/api/v1', '') + '?' + listQuery()), asAuthor.session.account_id);
    expect(seenByAuthor.items.some(item => item.can_delete)).toBe(false);
    expect((await failure(() => asAuthor.business.write(deletePath(first.id).replace('/api/v1', ''), 'DELETE', {})))?.status).toBe(404);
    expect((await (await reader.as()).business.write(deletePath(first.id).replace('/api/v1', ''), 'DELETE', {})).deleted).toBe(true);
    const rest = adaptCommentPage(await (await reader.as()).business.read(listPath(publication.id).replace('/api/v1', '') + '?' + listQuery()), readerId);
    expect(rest.items.map(item => item.body)).toEqual(['第二条评论']);
  }, 120_000);
});
