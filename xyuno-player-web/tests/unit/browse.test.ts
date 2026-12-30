import { describe, expect, test } from 'bun:test';
import { catalogQuery, type CatalogQueryInput } from '../../apps/player-web/src/services/catalog-query';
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
describe('v1 没有的功能入口', () => {
  test('数据分析路由自批 5 起开放，发现页可用', () => {
    expect(isV1023Visible('workAnalysis')).toBe(true);
    expect(isV1023Visible('discover')).toBe(true);
  });
});
