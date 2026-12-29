// v1 的收件箱只给 likes 与 system 两类未读；评论与关注各读一条事件取 unread_count（摘要视图属批 4）。
export const v1UnreadProbe = (category: string) => '/social/events?limit=1&category=' + category;
export function v1UnreadCounts(unread: Record<string, number> | undefined, comments: { unread_count?: number } | undefined, follows: { unread_count?: number } | undefined): Record<'like' | 'collection' | 'discussion' | 'follows' | 'system', number> {
  // 缺少的值保持 undefined，由调用方的整数校验拒绝，不用 0 顶替。
  return { like: unread?.likes, collection: follows?.unread_count, discussion: comments?.unread_count, follows: follows?.unread_count, system: unread?.system } as never;
}
