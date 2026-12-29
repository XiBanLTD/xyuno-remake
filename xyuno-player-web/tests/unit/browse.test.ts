import { describe, expect, test } from 'bun:test';
import { catalogQuery, type CatalogQueryInput } from '../../apps/player-web/src/services/catalog-query';
import { adaptCommentPage, commentPageSize, deletePath, listPath, listQuery, newestFirst, submitBody } from '../../apps/player-web/src/services/v1-comments';
import { v1Features } from '../../apps/player-web/src/services/v1-availability';
import { isV1023Visible } from '../../packages/web-shared/src/v1023';
const base: CatalogQueryInput = { family: 'discovery', sort: 'recommend', kind: 'role', query: '', category: '全部', topic: '全部分类', filters: {}, filterKeys: ['orientation', 'preference', 'gameplay', 'world', 'recommended'] };
describe('发现页的目录参数（v1 形状）', () => {
  test('推荐与最新排序，卡片视图，不带 random、seed、following', () => {
    expect(catalogQuery(base).toString()).toBe('limit=20&kind=character&sort=recommend&view=card');
    expect(catalogQuery({ ...base, sort: 'new' }).get('sort')).toBe('new');
    expect(catalogQuery({ ...base, sort: 'anything-else' }).get('sort')).toBe('new');
    expect(catalogQuery({ ...base, family: 'feed' }).toString()).toBe('limit=20&kind=character&sort=published');
    expect(catalogQuery({ ...base, kind: 'story' }).get('kind')).toBe('story');
    for (const input of [base, { ...base, family: 'feed' }, { ...base, kind: 'story', sort: 'new' }]) {
      const params = catalogQuery(input);
      expect(params.has('seed')).toBe(false);
      expect(params.has('following')).toBe(false);
      expect(params.get('sort')).not.toBe('random');
    }
  });
  test('搜索、标签、分类、筛选组与游标按 v1 的参数名发出', () => {
    const params = catalogQuery({ ...base, query: ' 钟表 ', category: '甜宠', topic: '原创', cursor: 'c.abc',
      filters: { orientation: 'BG', gameplay: '', world: '近代现代', recommended: '甜宠|纯爱' } });
    expect(params.get('q')).toBe('钟表');
    expect(params.get('tag')).toBe('甜宠');
    expect(params.get('category')).toBe('原创');
    expect(params.get('orientation')).toBe('BG');
    expect(params.has('gameplay')).toBe(false);
    expect(params.get('world')).toBe('近代现代');
    expect(params.getAll('tags')).toEqual(['甜宠', '纯爱']);
    expect(params.get('cursor')).toBe('c.abc');
  });
  test('只有发现页使用筛选组，首页不带', () => {
    const params = catalogQuery({ ...base, family: 'home', filters: { orientation: 'BG', recommended: '甜宠' } });
    expect(params.has('orientation')).toBe(false);
    expect(params.has('tags')).toBe(false);
  });
});
describe('评论适配', () => {
  const row = (id: string, account: string, at: string, text = id) => ({ id, account_id: account, text, created_at: at, status: 'active', author_name: account === 'me' ? '我' : null });
  test('路径与请求体符合 v1：列表、删除、只发 text', () => {
    expect(listPath('pub_1')).toBe('/api/v1/catalog/works/pub_1/comments');
    expect(deletePath('comment_1')).toBe('/api/v1/social/comments/comment_1');
    expect(submitBody('你好')).toEqual({ text: '你好' });
    expect(listQuery().toString()).toBe('limit=' + commentPageSize);
    expect(listQuery('comment_9').toString()).toBe(`limit=${commentPageSize}&cursor=comment_9`);
  });
  test('行转换：昵称缺省、状态按已公开处理、没有回复与点赞，只有本人可删除', () => {
    const page = adaptCommentPage({ items: [row('a', 'me', '2026-12-29T10:00:00Z'), row('b', 'other', '2026-12-29T11:00:00Z')], next_cursor: 'b' }, 'me');
    expect(page).toMatchObject({ total: 2, has_more: true, next_cursor: 'b' });
    expect(page.items[0]).toMatchObject({ comment_id: 'a', nickname: '我', body: 'a', status: 'approved', replies: 0, like_count: 0, liked: false, parent_id: null, can_delete: true });
    expect(page.items[1]).toMatchObject({ nickname: '玩家', can_delete: false });
    expect(adaptCommentPage({ items: [], next_cursor: null }).has_more).toBe(false);
    expect(adaptCommentPage({ items: [row('a', 'me', '2026-12-29T10:00:00Z')], next_cursor: null }).items[0].can_delete).toBe(false);
  });
  test('已加载的评论按时间倒序显示', () => {
    const sorted = newestFirst([row('old', 'x', '2026-12-28T00:00:00Z'), row('new', 'x', '2026-12-29T00:00:00Z'), row('mid', 'x', '2026-12-28T12:00:00Z')]);
    expect(sorted.map(item => item.id)).toEqual(['new', 'mid', 'old']);
  });
});
describe('v1 没有的功能入口', () => {
  test('关注流、导入角色卡、创作者收益、作品数据分析、改写消息、指令助手在 v1 下关闭，数据分析路由为未开放', () => {
    expect(v1Features).toEqual({ followFeed: false, importCard: false, creatorCenter: false, workAnalysis: false, rewriteMessage: false, readerCommands: false, sandboxFeedback: false, chargeQuestion: false, supportAssistant: false, badges: false, noticeClaim: false, inviteReward: false });
    expect(isV1023Visible('workAnalysis')).toBe(false);
    expect(isV1023Visible('discover')).toBe(true);
  });
});
