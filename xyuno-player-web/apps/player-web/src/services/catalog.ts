import { app, businessClient } from '../../../../packages/web-shared/src/store';
import { productRequest } from '../../../../packages/web-shared/src/services/product';

export async function productList(path: string, onFirstPage?: (page: Record<string, unknown>) => void): Promise<any[]> {
  const client = businessClient(),
    owner = app.key;
  if (!client) return [];
  const rows: any[] = [],
    seen = new Set<string>();
  let cursor = '';
  do {
    if (owner !== app.key || client !== businessClient())
      throw new Error('账号已切换，请重新加载。');
    const page = await client.read(
      path +
        (path.includes('?') ? '&' : '?') +
        'limit=100' +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    );
    if (!cursor) onFirstPage?.(page);
    rows.push(...(page.items || []));
    cursor = page.next_cursor || '';
    if (cursor && seen.has(cursor)) throw new Error('列表加载中断，请重试。');
    seen.add(cursor);
  } while (cursor);
  return rows;
}

export async function setPublicCollection(
  publicationId: string,
  current: any[],
) {
  const entry = current.find((row) => row.publication_id === publicationId);
  if (entry) {
    await productRequest('/library/collections/' + entry.id, 'DELETE');
    return current.filter((row) => row.id !== entry.id);
  }
  const created = await productRequest('/library/collections', 'POST', {
    publication_id: publicationId,
  });
  return [...current, created];
}
