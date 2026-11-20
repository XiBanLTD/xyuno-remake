export type PublicationVisibility = 'public' | 'unlisted' | 'private';
export const publicationVisibilityOptions: Array<{
  value: PublicationVisibility;
  label: string;
}> = [
  { value: 'public', label: '公开，所有人可见' },
  { value: 'unlisted', label: '部分可见，仅链接分享可见' },
  { value: 'private', label: '仅本地' },
];
// 可见性是发布意向，借用既有草稿存储持久化，不写入作品内容或送审快照。
export const publicationVisibilityKey = (id: string) =>
  'publicationVisibility:' + id;
export function savedPublicationVisibility(
  drafts: Record<string, unknown>,
  id: string,
): PublicationVisibility | undefined {
  const value = drafts[publicationVisibilityKey(id)];
  return value === 'public' || value === 'unlisted' || value === 'private'
    ? value
    : undefined;
}

// Library metadata: an explicitly completed private save, not an editing draft.
export const localWorkKey = (id: string) => 'localWork:' + id;
export function isLocalWork(drafts: Record<string, unknown>, id: string): boolean {
  return drafts[localWorkKey(id)] === true ||
    (savedPublicationVisibility(drafts, id) === 'private' && !drafts['role:' + id]);
}
