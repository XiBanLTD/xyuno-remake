import type { ProductRow } from '../../../../packages/web-shared/src/services/product';

// V4 returns newest history in ascending order and uses next_cursor for
// forward reads. Commit only a complete batch, never a partial catch-up.
export async function notificationPages(
  read: (path: string) => Promise<ProductRow>,
  category: string,
  cursor: string | undefined,
  before: string,
  current: () => boolean,
) {
  const base = '/social/events?category=' + encodeURIComponent(category) + '&limit=30';
  const items: ProductRow[] = [];
  while (current()) {
    const suffix = before ? '&before=' + encodeURIComponent(before)
      : cursor === undefined ? '' : '&after=' + encodeURIComponent(cursor);
    const page = await read(base + suffix);
    if (!current()) return;
    const next = String(page.next_cursor);
    if (!Array.isArray(page.items)) throw new Error('Invalid notification page');
    const forward = !before && cursor !== undefined;
    if (page.items.length) {
      if (!/^\d+$/.test(next) || next !== String(page.items.at(-1).seq) ||
          (forward && BigInt(next) <= BigInt(cursor!)))
        throw new Error('Invalid notification cursor');
      items.push(...page.items);
    } else if (page.has_more) {
      throw new Error('Notification cursor did not advance');
    }
    if (!forward || !page.has_more) return {
      items,
      cursor: page.items.length ? next : cursor ?? '0',
      before: page.before_cursor || '',
      through: page.read_through,
    };
    cursor = next;
  }
}
