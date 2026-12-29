import type { RoleCard, Target, Workspace } from '../../../../packages/contracts/types';

type Row = Record<string, any>;
export type ShelfBook = {
  key: string; name: string; card: RoleCard; available: boolean;
  author: string; publicationId?: string; heat: number; likes: { id: string; likeCount: number; ownLikeCount: number; liked: boolean };
  collections: Row[]; kind: string; target: Target; updatedAt: string;
};
/** Only explicit collections enter the cabinet. Merge own public/private
 * versions by work identity without adding uncollected works or drafts. */
export function bookshelf(data: Workspace, works: Map<string, Row>, collections: Row[], publications: Row[] = []): ShelfBook[] {
  const books = new Map<string, ShelfBook>();
  const worksById = new Map([...works.values()].map(work => [work.id, work]));
  const rolesById = new Map(data.roles.map(role => [role.id, role]));
  const sourceWorks = new Map(publications.map(row => [row.id, row.source_work_id]));
  for (const entry of collections) {
    // Older responses can still contain a work relation for a copied role.
    const parent = entry.kind === 'character' && worksById.get(entry.work_id)?.source_publication_id;
    const row = parent ? { ...entry, publication_id:parent, work_id:null } : entry;
    const workId = row.work_id || sourceWorks.get(row.publication_id);
    const work = worksById.get(workId);
    const localId = work?.client_ref || work?.id;
    const role = rolesById.get(localId);
    const key = work ? 'work:' + work.id : row.publication_id ? 'publication:' + row.publication_id : 'work:' + row.work_id;
    const existing = books.get(key);
    if (existing) { existing.collections.push(row); continue; }
    const available = row.available !== false && !!(row.publication_id || localId);
    const content = available ? (row.publication_id ? row.content : role || row.content) || {} : {};
    const name = available ? row.name || role?.name || '未命名角色' : '内容已不可用';
    const card = { ...content, id: row.publication_id || localId || key, name, featured: !!row.featured,
      cover: available ? content.cover || row.cover || '' : '', tags: content.tags || [] } as RoleCard;
    books.set(key, { key, name, card, available, author: row.author_name || '创作者', publicationId: row.interaction_publication_id || row.publication_id,
      heat: Number(row.heat) || 0, likes: { id: row.interaction_publication_id || row.publication_id || '', likeCount: Number(row.like_count) || 0, ownLikeCount: Number(row.own_like_count) || 0, liked: !!row.liked }, collections: [row], kind: row.kind,
      target: { page: row.kind === 'character' ? 'cardDetail' : 'novelDetail',
        id: row.publication_id || localId, tab: row.publication_id ? 'public' : undefined }, updatedAt: row.created_at || '' });
  }
  return [...books.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key));
}

/** Resume only an existing conversation with a turn. Viewing details or an
 * opening greeting alone must not turn a shelf click into a new conversation. */
export function bookshelfTarget(book: ShelfBook, data: Workspace, works: Map<string, Row>): Target {
  const privateIds = new Set(book.collections.map(row => row.work_id).filter(Boolean));
  if (book.key.startsWith('work:')) privateIds.add(book.key.slice(5));
  const publicIds = new Set(book.collections.map(row => row.publication_id).filter(Boolean));
  if (book.publicationId) publicIds.add(book.publicationId);
  const localIds = new Set<string>();
  for (const [localId, work] of works) {
    if (privateIds.has(work.id) || publicIds.has(work.source_publication_id)) localIds.add(localId);
  }
  for (const role of data.roles) if (role.sourcePublicationId && publicIds.has(role.sourcePublicationId)) localIds.add(role.id);
  if (book.target.tab !== 'public' && book.target.id) localIds.add(book.target.id);
  const session = (data.sessions || []).filter(row => localIds.has(row.contentId)
    && row.kind === (book.kind === 'character' ? 'role' : 'story')
    && (row.pending || row.lastTask || row.messages.some(message => message.role === 'user' || (message.seq || 0) > 1)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  return session ? { page: session.kind === 'role' ? 'chatRoom' : 'reader', id: session.id } : book.target;
}
