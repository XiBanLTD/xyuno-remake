import type { Target, RoleCard, Session } from '../../../../packages/contracts/types';

type Work = Record<string, any>;

/** Resolve the card behind a conversation without relying on one cache key. */
export function conversationDetailTarget(
  session: Pick<Session, 'kind' | 'contentId'>,
  roles: RoleCard[],
  works: Iterable<Work>,
): Target | undefined {
  const rows = [...works];
  const role = session.kind === 'role'
    ? roles.find(item => item.id === session.contentId)
    : undefined;
  const work = rows.find(item => item.id === session.contentId || item.client_ref === session.contentId);
  if (!role && !work) return undefined;
  const sourcePublicationId = role?.sourcePublicationId
    || work?.source_publication_id
    || work?.sourcePublicationId
    || work?.content?.sourcePublicationId;
  const page = session.kind === 'role' ? 'cardDetail' : 'novelDetail';
  if (sourcePublicationId) return { page, id: sourcePublicationId, tab: 'public' };
  const id = role?.id || work?.client_ref || work?.id || session.contentId;
  return id ? { page, id } : undefined;
}
