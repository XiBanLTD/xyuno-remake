// 发现页读 GET /catalog/works 的参数。v1 的排序只有 new、popular、recommend、published，
// 游标是排序值加 id（Q11），没有 random/seed，也没有 following。
export type CatalogQueryInput = {
  family: string;
  sort: string;
  kind: string;
  query: string;
  category: string;
  topic: string;
  filters: Record<string, string>;
  filterKeys: readonly string[];
  cursor?: string;
};
export function catalogQuery(input: CatalogQueryInput) {
  const sort = input.family === 'feed' ? 'published' : input.sort === 'recommend' ? 'recommend' : 'new';
  const params = new URLSearchParams({ limit: '20', kind: input.kind === 'story' ? 'story' : 'character', sort });
  if (input.family !== 'feed') params.set('view', 'card');
  if (input.query.trim()) params.set('q', input.query.trim());
  if (input.category !== '全部') params.set('tag', input.category);
  if (input.topic !== '全部分类') params.set('category', input.topic);
  if (input.family === 'discovery') for (const key of input.filterKeys) {
    if (key === 'recommended') for (const value of (input.filters.recommended || '').split('|').filter(Boolean)) params.append('tags', value);
    else if (input.filters[key]) params.set(key, input.filters[key]);
  }
  if (input.cursor) params.set('cursor', input.cursor);
  return params;
}
