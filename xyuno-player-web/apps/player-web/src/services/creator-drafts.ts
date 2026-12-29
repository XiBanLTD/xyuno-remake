import type { RoleCard } from '../../../../packages/contracts/types';

export const ROLE_DRAFT_LIMIT = 5;
const timestamp = (value: unknown) => typeof value === 'string' ? Date.parse(value) || 0 : 0;
export function creatorCards(roles: RoleCard[], drafts: Record<string, unknown>, statuses: Record<string, string> = {}) {
  const copies = new Set(roles.filter(role => role.sourcePublicationId).map(role => role.id));
  const cards = new Map(roles.filter(role => !copies.has(role.id)).map(role => [role.id, role]));
  for (const [key, raw] of Object.entries(drafts)) {
    if (!key.startsWith('role:') || !raw || typeof raw !== 'object') continue;
    const role = raw as RoleCard;
    if (!role.id || key !== 'role:' + role.id || role.sourcePublicationId || copies.has(role.id)) continue;
    if (!cards.has(role.id) || statuses[role.id] === 'draft') cards.set(role.id, role);
  }
  const modified = (role: RoleCard) => Math.max(timestamp(role.updatedAt), timestamp((drafts['role:' + role.id] as RoleCard | undefined)?.updatedAt));
  return [...cards.values()].sort((a, b) => modified(b) - modified(a) || a.id.localeCompare(b.id));
}

// A saved work and its explicit editing draft are separate views of one ID.
// Public/local state must not hide the draft or turn cleanup into work deletion.
export function creatorDraftCards(roles: RoleCard[], drafts: Record<string, unknown>, statuses: Record<string, string>) {
  const cards = creatorCards(roles, drafts, Object.fromEntries(Object.keys(statuses).map(id => [id, 'draft'])));
  return cards.filter(role => statuses[role.id] === 'draft' || !!drafts['role:' + role.id])
    // Formal saves must not reorder or extend the lifetime of an older draft.
    .sort((a, b) => timestamp(b.updatedAt) - timestamp(a.updatedAt) || a.id.localeCompare(b.id));
}

// Serialize retention per workspace, recomputing after every deletion so an
// edit arriving during a request cannot be pruned from a stale candidate list.
const running = new WeakMap<object, Promise<number>>();
export function retainRecentDrafts(options: {
  owner: { roles: RoleCard[]; drafts: Record<string, unknown> };
  current: () => boolean;
  statuses: () => Promise<Record<string, string>>;
  remove: (id: string, status: string) => Promise<void>;
}) {
  const existing = running.get(options.owner);
  if (existing) return existing;
  const task = (async () => {
    let removed = 0;
    while (options.current()) {
      const statuses = await options.statuses();
      if (!options.current()) break;
      const candidates = creatorDraftCards(options.owner.roles, options.owner.drafts, statuses);
      if (candidates.length <= ROLE_DRAFT_LIMIT) break;
      const oldest = candidates.at(-1)!;
      await options.remove(oldest.id, statuses[oldest.id] || 'draft');
      removed++;
    }
    return removed;
  })();
  running.set(options.owner, task);
  void task.finally(() => { if (running.get(options.owner) === task) running.delete(options.owner); }).catch(() => {});
  return task;
}
