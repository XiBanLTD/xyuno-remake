import type { BusinessWorkspace } from '../../../../packages/web-shared/src/services/business';
import { isLocalWork, type PublicationVisibility } from '../../../../packages/web-shared/src/services/publication-visibility';

type Row = Record<string, any>;
export type CreatorStatus = 'draft' | 'local' | 'pending' | 'approved' | 'rejected';
const newest = (rows: Row[]) => [...rows].sort((a, b) =>
  Date.parse(b.created_at || b.updated_at || 0) - Date.parse(a.created_at || a.updated_at || 0) ||
  Number(b.source_revision || 0) - Number(a.source_revision || 0),
);

export function currentPublicationVisibility(workId: string, publications: Row[], reviews: Row[]): PublicationVisibility {
  const review = newest(reviews.filter(row => row.work_id === workId))[0];
  const publication = newest(publications.filter(row => row.source_work_id === workId))[0];
  const value = review?.status === 'pending' ? review.requested_visibility : publication?.visibility;
  return value === 'public' || value === 'unlisted' ? value : 'private';
}

export function creatorStatuses(works: Map<string, Row>, publications: Row[], reviews: Row[], drafts: Record<string, unknown> = {}, published?: Map<string,string>, withdrawn?: Set<string>) {
  const result: Record<string, CreatorStatus> = {};
  for (const [frontendId, work] of works) {
    const publication = newest(publications.filter(row => row.source_work_id === work.id))[0];
    const review = newest(reviews.filter(row => row.work_id === work.id))[0];
    // Actual public/pending state wins over cached local-save metadata.
    if (review?.status === 'pending') result[frontendId] = 'pending';
    else if (publication && ['public', 'unlisted'].includes(publication.visibility) && publication.moderation_status === 'approved')
      {
        result[frontendId] = 'approved';
        published?.set(frontendId,publication.id);
      }
    else if (isLocalWork(drafts, frontendId) && (!publication || publication.visibility === 'private')) result[frontendId] = 'local';
    else if (review?.status === 'rejected') result[frontendId] = 'rejected';
    else result[frontendId] = 'draft';
    // A withdrawn publication still has a saved work, even without local-save metadata.
    if (publication?.visibility === 'private' && ['approved', 'taken_down'].includes(publication.moderation_status)
        && (result[frontendId] === 'draft' || result[frontendId] === 'local')) {
      result[frontendId] = 'local';
      withdrawn?.add(frontendId);
    }
  }
  return result;
}

export async function submitCreatorPublication(
  client: BusinessWorkspace,
  frontendId: string,
  visibility: PublicationVisibility,
  current: () => boolean,
) {
  const ensureCurrent = () => { if (!current()) throw new Error('账号或作品已切换，本次操作已停止。'); };
  ensureCurrent();
  const publications = await client.list('/publications?view=directory');
  ensureCurrent();
  const work = client.work(frontendId);
  const publication = newest(publications.filter(row => row.source_work_id === work.id))[0];
  if (visibility === 'private') {
    if (publication) await client.write('/publications/' + publication.id, 'PATCH', {
      revision: publication.revision, visibility: 'private',
    });
    ensureCurrent();
    return;
  }
  await client.preparePublication(frontendId);
  ensureCurrent();
  const result = publication
    ? await client.write('/publications/' + publication.id, 'PATCH', {
      revision: publication.revision, visibility, refresh_content: true,
    })
    : await client.write('/publications', 'POST', { work_id: work.id, visibility });
  ensureCurrent();
  if (result.review_status !== 'pending') throw new Error('作品已保存，但未确认进入审核，请重试提交。');
  return result;
}
