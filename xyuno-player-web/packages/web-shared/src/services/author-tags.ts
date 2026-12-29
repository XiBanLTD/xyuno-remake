import type { RoleCard } from '../../../contracts/types';

export const TAG_LIMIT = 6;

export function addAuthorTag(role: Pick<RoleCard, 'tags'>, input: string) {
  const tag = input.trim();
  if (!tag) return 'empty';
  if (role.tags.includes(tag)) return 'duplicate';
  if (role.tags.length >= TAG_LIMIT) return 'full';
  role.tags = [...role.tags, tag];
  return 'added';
}
