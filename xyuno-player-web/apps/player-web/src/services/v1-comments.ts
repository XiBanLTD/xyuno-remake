// v1 的作品评论：GET/POST /catalog/works/:id/comments，删除走 DELETE /social/comments/:id。
// 与 V4 社区讨论的差异：没有回复、点赞、提及展示、排序、总数和"定位到某条评论"，行里只有 text 与 author_name。
export const commentPageSize = 20;
export type V1CommentRow = { id: string; account_id: string; text: string; created_at: string; status?: string; author_name?: string | null };
export type DiscussionComment = {
  comment_id: string; account_id: string; nickname: string; body: string; created_at: string; status: string;
  is_author: boolean; is_creator: boolean; liked: boolean; like_count: number; replies: number;
  parent_id: null; parent_excerpt: null; mentioned_nickname: null; can_delete: boolean; badges: [];
};
export type DiscussionPage = { total: number; has_more: boolean; items: DiscussionComment[]; next_cursor: string | null };
export const listPath = (work: string) => '/api/v1/catalog/works/' + encodeURIComponent(work) + '/comments';
export const deletePath = (id: string) => '/api/v1/social/comments/' + encodeURIComponent(id);
export function listQuery(cursor?: string | null) {
  const query = new URLSearchParams({ limit: String(commentPageSize) });
  if (cursor) query.set('cursor', cursor);
  return query;
}
// 评论 id 带随机 UUID，v1 按 id 分页，页内与页间顺序不代表时间；玩家端按时间倒序展示已加载的部分。
export function adaptCommentPage(result: { items: V1CommentRow[]; next_cursor: string | null }, viewer?: string): DiscussionPage {
  const items = result.items.map(row => ({
    comment_id: row.id, account_id: row.account_id, nickname: row.author_name || '玩家', body: row.text, created_at: row.created_at,
    status: 'approved', is_author: false, is_creator: false, liked: false, like_count: 0, replies: 0,
    parent_id: null, parent_excerpt: null, mentioned_nickname: null, can_delete: !!viewer && viewer === row.account_id, badges: [] as [],
  }));
  return { total: items.length, has_more: !!result.next_cursor, items, next_cursor: result.next_cursor };
}
export const newestFirst = <T extends { created_at: string }>(items: T[]) => [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
export const submitBody = (text: string) => ({ text });
