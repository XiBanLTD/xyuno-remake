import type {PoolClient} from 'pg';
import {Database} from '../database.js';

// An operator first freezes the submitting/deciding endpoints on *all* instances.
// Historical records enter the same durable outbox as new submissions. Applications
// remain drained until Business has acknowledged delivery and reconciliation passes.
const sources = {
  review: 'product_reviews', creator: 'product_creators', report: 'product_reports',
  participation: 'product_participations', withdrawal: 'product_withdrawals',
} as const;
export type ArchiveDomain = keyof typeof sources;

async function stageDomain(c:PoolClient, domain:ArchiveDomain) {
  const table=sources[domain];
  const owner = domain==='report'?'r.target_account_id':'r.account_id';
  const status = domain==='participation'?'r.review_status':'r.status';
  const material = "to_jsonb(r) - ARRAY['status','review_status','reason','resolution','review_reason','reviewed_by','decided_at','updated_at','primary_claimed','secondary_claimed']";
  let extra="'{}'::jsonb";
  if(domain==='report') extra="jsonb_build_object('reason', r.reason)";
  if(domain==='withdrawal') extra="jsonb_build_object('amount',r.amount::text)";
  if(domain==='review') extra=`jsonb_build_object('assets',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'object_key',a.object_key,'bytes',a.bytes,'width',a.width,'height',a.height) ORDER BY a.id)
    FROM case_archive_assets ref JOIN assets a ON a.id=ref.asset_id WHERE ref.review_id=r.id),'[]'::jsonb))`;
  const ownerMismatch=await c.query(`SELECT EXISTS(SELECT FROM ${table} r LEFT JOIN accounts a ON a.id=${owner} WHERE a.tenant_id IS NULL) missing`);
  if(ownerMismatch.rows[0].missing) throw Error('Unresolved tenant for historical '+domain);
  const limitations:Record<ArchiveDomain,string[]> = {
    review:['per_review_age_rating_unrecorded','historical_object_bytes_unverified'],
    creator:['only_current_application_survives'],report:['target_content_at_submission_unrecorded'],
    participation:['activity_rules_at_submission_unrecorded'],withdrawal:['external_payout_unrecorded'],
  };
  const submissions=await c.query(`INSERT INTO case_archive_submissions(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence)
    SELECT $1,r.id,r.id,a.tenant_id,r.account_id,r.created_at,(${material})||(${extra})||jsonb_build_object('historical_source','legacy_row','limitations',$2::jsonb)
    FROM ${table} r JOIN accounts a ON a.id=${owner} ORDER BY r.id`, [domain,JSON.stringify(limitations[domain])]);
  // recorded_at is the capture time. Missing historical decision timestamps stay missing.
  const outcome = "(to_jsonb(r)-ARRAY['snapshot','statement','evidence'])" +
    (domain==='withdrawal'?"||jsonb_build_object('amount',r.amount::text)":"");
  const events=await c.query(`INSERT INTO case_archive_outbox(domain,case_id,attempt_id,status,outcome)
    SELECT $1,r.id,r.id,${status},${outcome} FROM ${table} r ORDER BY r.id`, [domain]);
  if(events.rowCount !== submissions.rowCount) throw Error('Archive baseline mismatch for '+domain);
  return events.rowCount!;
}

export async function stageCaseArchives(db:Database) {
  return db.transaction(async c=>{
    // Source-row locks precede the settings lock, as in the run-time trigger.
    await c.query(`LOCK TABLE ${Object.values(sources).join(',')}, accounts, asset_references, assets IN SHARE ROW EXCLUSIVE MODE`);
    const settings=await c.query('SELECT enabled FROM case_archive_settings WHERE singleton FOR UPDATE');
    if(settings.rows.length!==1) throw Error('Missing Client case archive migration');
    if(settings.rows[0].enabled) {
      // Legacy or stray manual enablement must not silently mark an incomplete migration done.
      for(const [domain,table] of Object.entries(sources)){
        const drift=await c.query(`SELECT EXISTS(SELECT FROM ${table} r WHERE NOT EXISTS(
          SELECT FROM case_archive_submissions s WHERE s.domain=$1 AND s.case_id=r.id)
          OR NOT EXISTS(SELECT FROM case_archive_outbox o WHERE o.domain=$1 AND o.case_id=r.id)
        ) missing`,[domain]);
        if(drift.rows[0].missing) throw Error('Archive capture already enabled with unrecorded '+domain);
      }
      return {alreadyEnabled:true,staged:{}};
    }
    const dirty=await c.query('SELECT EXISTS(SELECT FROM case_archive_submissions) OR EXISTS(SELECT FROM case_archive_outbox) AS dirty');
    if(dirty.rows[0].dirty) throw Error('Inactive archive contains events; reconcile before cutover');
    // Only the original submission reference proves this asset belonged to the review.
    await c.query(`INSERT INTO case_archive_assets(review_id,asset_id)
      SELECT r.id,ref.asset_id FROM product_reviews r JOIN asset_references ref
      ON ref.resource_id=r.id AND ref.account_id=r.account_id AND ref.kind='publication'
      JOIN assets a ON a.id=ref.asset_id ON CONFLICT DO NOTHING`);
    const counts:Partial<Record<ArchiveDomain,number>>={};
    for(const domain of Object.keys(sources) as ArchiveDomain[]) counts[domain]=await stageDomain(c,domain);
    await c.query('UPDATE case_archive_settings SET enabled=true WHERE singleton');
    return {alreadyEnabled:false,staged:counts};
  });
}
