import type {PoolClient} from 'pg';
import type {Database} from '../database.js';
import type {DashboardRollupResult,DashboardRollupStore} from '../../business/ports/dashboard-rollup.js';
import type {AuditDimension} from '../../business/ports/security-audit.js';
import {PROJECTOR_VERSION,ROLLUP_VERSION,USER_ROLLUP_VERSION} from './dashboard-index.js';
import {classifiedCte,rollupCellColumns} from './dashboard-summary.js';
import {rollupSelections,rollupTimeText,rollupViewBit} from './dashboard-rollup-format.js';
import {buildUserHour,markUserHour,rewriteUserDay} from './user-rollup-build.js';

/** Hours examined per call: the newest candidates in line, each tried for its advisory lock. */
const CANDIDATES=16;
/** An hour is built only after it ended this long ago, so late writes of the hour have arrived (design C21). */
const SETTLE_MS=2*60*1000;
const HOUR_MS=3600*1000;

const cell=rollupCellColumns.join(',');
const cellFrom=(alias:string)=>rollupCellColumns.map(column=>`${alias}.${column}`).join(',');
/** SQL text of a timestamptz column as UTC ISO text; passed back to the database as a timestamptz parameter. */
const hourOf=(column:string)=>`to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

const queuedHours=`SELECT DISTINCT date_trunc('hour',r.request_time,'UTC') AS hour
   FROM business_archive.security_audit_dashboard_queue q JOIN business_archive.security_audit_records r ON r.id=q.record_id`;

/**
 * The statement that turns one dimension selection and one classification mode into stats documents. Mode 'all' covers the request-stage
 * segments (classification of scenario=all), mode 'card' the work and card-review segments (scenario=card): together they give every
 * segment its part for the selection. Besides the documents it writes the user bits of the same classification.
 * Documents are written at two levels in one pass: per tenant, and over all tenants (tenant_id NULL).
 */
function statsStatement(selection:AuditDimension,mode:'all'|'card'){
 const args:unknown[]=[];
 const param=(value:unknown,type='text')=>{args.push(value);return `$${args.length}::${type}`;};
 const {sql:base}=classifiedCte({from:'FROM pg_temp.dashboard_rollup_rows i',conditions:['true'],args,param},selection,mode,rollupCellColumns);
 if(!rollupSelections.includes(selection))throw new Error('Unknown dimension selection: '+selection);
 const key=`lv,kt,${cell},seg,gk`;
 const time=(expression:string)=>rollupTimeText(expression);
 const first="(array_agg(record_id ORDER BY request_time,record_id))[1]";
 // Dimension counts depend on the selection only for work detections (their modality filter); request-stage segments carry them under "all".
 const withDimensions=mode==='card'||selection==='all';
 const userBit=mode==='card'?`${rollupViewBit(selection,'card')}`
  :`CASE stage WHEN 'input' THEN ${rollupViewBit(selection,'input')} WHEN 'output' THEN ${rollupViewBit(selection,'output')} ELSE ${rollupViewBit(selection,'unknown')} END`;
 const sql=`WITH ${base},
  g AS MATERIALIZED (
   SELECT x.*,jsonb_build_array(x.lv,x.kt,x.r4,x.source,x.match_model_id,x.match_model_version,x.match_policy_ref,x.match_policy_version,x.seg)::text AS gk
   FROM (SELECT b.*,CASE WHEN b.manual THEN 'manual' WHEN b.is_work THEN 'work' ELSE b.stage END AS seg,l.lv,CASE WHEN l.lv='tenant' THEN b.tenant_id END AS kt
    FROM base b CROSS JOIN (VALUES ('tenant'),('all')) AS l(lv)
    WHERE (b.in_main OR b.in_card) AND NOT (l.lv='tenant' AND b.tenant_id IS NULL)) x
  ),
  k AS (SELECT ${key},
    count(*) AS n,
    count(*) FILTER (WHERE in_main AND risk_eff) AS r,
    count(*) FILTER (WHERE linked) AS lk,
    count(*) FILTER (WHERE in_main AND card_context) AS cx,
    count(*) FILTER (WHERE in_main AND conversation) AS cv,
    count(*) FILTER (WHERE with_content) AS ct,
    count(*) FILTER (WHERE in_main AND invalid_scan_result) AS iv,
    count(*) FILTER (WHERE in_main AND technical='failed') AS f,
    count(*) FILTER (WHERE in_main AND technical='unknown') AS u,
    count(*) FILTER (WHERE in_main AND technical NOT IN ('failed','unknown')) AS c,
    count(*) FILTER (WHERE in_main AND risk_eff AND cardinality(sel_cats)>0) AS cg,
    count(*) FILTER (WHERE in_main AND risk_eff AND cardinality(sel_cats)=0) AS uc,
    count(*) FILTER (WHERE in_main AND risk_eff AND cardinality(sel_cats)>1) AS mu,
    count(*) FILTER (WHERE is_work AND status_detected) AS det,
    min(request_time) AS lo,max(request_time) AS hi,
    ${first} AS lo_id,(array_agg(record_id ORDER BY request_time DESC,record_id DESC))[1] AS hi_id
   FROM g GROUP BY ${key}),
  sv AS (SELECT gk,jsonb_object_agg(k,jsonb_build_array(c,rc,ft,fid)) AS doc FROM (
    SELECT gk,service_code AS k,count(*) AS c,count(*) FILTER (WHERE risk_eff) AS rc,${time('min(request_time)')} AS ft,${first} AS fid
    FROM g WHERE in_main GROUP BY gk,service_code) t GROUP BY gk),
  rk AS (SELECT gk,jsonb_object_agg(k,jsonb_build_array(c,ft,fid)) AS doc FROM (
    SELECT gk,sev AS k,count(*) AS c,${time('min(request_time)')} AS ft,${first} AS fid
    FROM g WHERE in_main GROUP BY gk,sev) t GROUP BY gk),
  ca AS (SELECT gk,jsonb_object_agg(cat,doc) AS doc FROM (
    SELECT gk,cat,jsonb_object_agg(sev,jsonb_build_array(c,ft,fid)) AS doc FROM (
     SELECT g.gk,u.cat,g.sev,count(*) AS c,${time('min(g.request_time)')} AS ft,(array_agg(g.record_id ORDER BY g.request_time,g.record_id))[1] AS fid
     FROM g,unnest(g.sel_cats) AS u(cat) WHERE g.in_main AND g.risk_eff GROUP BY g.gk,u.cat,g.sev) t GROUP BY gk,cat) t2 GROUP BY gk),
  lb AS (SELECT gk,jsonb_object_agg(label,jsonb_build_array(c,ft,fid,ord)) AS doc FROM (
    SELECT g.gk,u.label,count(*) AS c,${time('min(g.request_time)')} AS ft,
     (array_agg(g.record_id ORDER BY g.request_time,g.record_id))[1] AS fid,(array_agg(u.ord ORDER BY g.request_time,g.record_id))[1] AS ord
    FROM g,unnest(g.sel_labels) WITH ORDINALITY AS u(label,ord) WHERE g.in_main GROUP BY g.gk,u.label) t GROUP BY gk)${withDimensions?`,
  dm AS (SELECT gk,jsonb_object_agg(dim,jsonb_build_array(total,risk)) AS doc FROM (
    SELECT g.gk,u.dim,count(*) AS total,count(*) FILTER (WHERE u.dim=ANY(g.dims_risk)) AS risk
    FROM g,unnest(g.dims_present) AS u(dim) WHERE g.in_dim GROUP BY g.gk,u.dim) t GROUP BY gk)`:''},
  users AS (INSERT INTO pg_temp.dashboard_rollup_user_parts(${cell},tenant_id,account_id,bit)
    SELECT DISTINCT ${cell},tenant_id,account_id,${userBit} FROM base
    WHERE in_main AND linked AND tenant_id IS NOT NULL AND tenant_id<>'' RETURNING 1)
  INSERT INTO pg_temp.dashboard_rollup_parts(lv,tenant_id,${cell},seg,d,doc)
  SELECT k.lv,k.kt,${cellFrom('k')},k.seg,'${selection}',jsonb_build_object(
    'n',k.n,'r',k.r,'lk',k.lk,'cx',k.cx,'cv',k.cv,'ct',k.ct,'iv',k.iv,'f',k.f,'u',k.u,'c',k.c,'cg',k.cg,'uc',k.uc,'mu',k.mu,'det',k.det,
    'ob',jsonb_build_array(${time('k.lo')},k.lo_id,${time('k.hi')},k.hi_id),
    'sv',coalesce(sv.doc,'{}'::jsonb),'rk',coalesce(rk.doc,'{}'::jsonb),'ca',coalesce(ca.doc,'{}'::jsonb),'lb',coalesce(lb.doc,'{}'::jsonb)${withDimensions?`,
    'dm',coalesce(dm.doc,'{}'::jsonb)`:''})
  FROM k LEFT JOIN sv ON sv.gk=k.gk LEFT JOIN rk ON rk.gk=k.gk LEFT JOIN ca ON ca.gk=k.gk LEFT JOIN lb ON lb.gk=k.gk${withDimensions?' LEFT JOIN dm ON dm.gk=k.gk':''}`;
 return {sql,args};
}

const cellColumnDefinitions='r4 boolean NOT NULL,source text NOT NULL,match_model_id text NOT NULL,match_model_version text NOT NULL,match_policy_ref text NOT NULL,match_policy_version text NOT NULL';

export class PgDashboardRollupStore implements DashboardRollupStore {
 constructor(private readonly db:Database){}

 async buildNext(now:Date):Promise<DashboardRollupResult>{
  return this.db.transaction(async client=>{
   const state=(await client.query<{projector_version:number;backfill_target:number;covered_from:string|null}>(
    'SELECT projector_version,backfill_target,covered_from::text FROM business_archive.security_audit_dashboard_state WHERE singleton')).rows[0];
   // Same invariant as the summary reads (dashboardIndexServes): completed = every record is projected or queued; a running backfill of
   // this version covers records strictly later than covered_from. Anything else projects nothing a rollup could rely on.
   const completed=state.projector_version===PROJECTOR_VERSION;
   if(!completed&&!(state.projector_version<PROJECTOR_VERSION&&state.backfill_target===PROJECTOR_VERSION&&state.covered_from!==null))return {outcome:'none'};
   const lowerBound=completed?null:state.covered_from;
   const settled=new Date(now.getTime()-SETTLE_MS-HOUR_MS).toISOString();
   const candidates=(await client.query<{hour:string}>(
    `WITH c AS (
       SELECT hour FROM business_archive.security_audit_dashboard_rollup_dirty WHERE hour<=$3::timestamptz AND ($4::timestamptz IS NULL OR hour>$4::timestamptz)
       UNION
       SELECT hour FROM business_archive.security_audit_dashboard_rollup_hours
       WHERE (rollup_version<>$1 OR projector_version<>$2 OR users_rollup_version<>$5) AND hour<=$3::timestamptz AND ($4::timestamptz IS NULL OR hour>$4::timestamptz)),
     q AS MATERIALIZED (${queuedHours})
     SELECT ${hourOf('c.hour')} AS hour FROM c WHERE NOT EXISTS (SELECT 1 FROM q WHERE q.hour=c.hour) ORDER BY c.hour DESC LIMIT ${CANDIDATES}`,
    [ROLLUP_VERSION,PROJECTOR_VERSION,settled,lowerBound,USER_ROLLUP_VERSION])).rows.map(row=>row.hour);
   for(const hour of candidates){
    const locked=(await client.query<{locked:boolean}>(
     `SELECT pg_try_advisory_xact_lock(hashtextextended('dashboard_rollup:'||extract(epoch FROM $1::timestamptz)::bigint,0)) AS locked`,[hour])).rows[0].locked;
    if(!locked)continue;
    return this.build(client,hour);
   }
   return {outcome:'none'};
  });
 }

 /** One Rollup_Hour, under its advisory lock, in the caller's transaction (READ COMMITTED). */
 private async build(client:PoolClient,hour:string):Promise<DashboardRollupResult>{
  // The change-log rows this rebuild answers for. Rows appended later stay for the next rebuild (requirement 17.8).
  const dirty=(await client.query<{id:string}>(
   'SELECT id::text FROM business_archive.security_audit_dashboard_rollup_dirty WHERE hour=$1::timestamptz',[hour])).rows.map(row=>row.id);
  const queued=(await client.query<{queued:boolean}>(
   `SELECT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_queue q JOIN business_archive.security_audit_records r ON r.id=q.record_id
     WHERE r.request_time>=$1::timestamptz AND r.request_time<$1::timestamptz+interval '1 hour') AS queued`,[hour])).rows[0].queued;
  if(queued)return {outcome:'skipped',hour};

  // Only the user version is out of date (a new version of the user part, an hour built before 0049): the dashboard part and the change log stay.
  // An hour whose markers are all current is rebuilt as a whole, as before.
  const marker=(await client.query<{rollup_version:number;projector_version:number;users_rollup_version:number}>(
   'SELECT rollup_version,projector_version,users_rollup_version FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour=$1::timestamptz',[hour])).rows[0];
  const usersOnly=!dirty.length&&marker?.rollup_version===ROLLUP_VERSION&&marker.projector_version===PROJECTOR_VERSION&&marker.users_rollup_version!==USER_ROLLUP_VERSION;
  await client.query('CREATE TEMP TABLE dashboard_rollup_rows (LIKE business_archive.security_audit_dashboard_index) ON COMMIT DROP');
  if(!usersOnly)await client.query(`CREATE TEMP TABLE dashboard_rollup_parts (lv text NOT NULL,tenant_id text,${cellColumnDefinitions},seg text NOT NULL,d text NOT NULL,doc jsonb NOT NULL) ON COMMIT DROP`);
  if(!usersOnly)await client.query(`CREATE TEMP TABLE dashboard_rollup_user_parts (${cellColumnDefinitions},tenant_id text NOT NULL,account_id text NOT NULL,bit integer NOT NULL) ON COMMIT DROP`);
  // The rows of the hour as the summary reads them (indexFrom, indexScope): visible, current revision and projector version, not queued.
  await client.query(
   `INSERT INTO pg_temp.dashboard_rollup_rows
    SELECT i.* FROM business_archive.security_audit_dashboard_index i
    JOIN business_archive.security_audit_records r ON r.id=i.record_id AND r.dashboard_revision=i.revision
    WHERE i.visible AND i.projector_version=$2 AND i.request_time>=$1::timestamptz AND i.request_time<$1::timestamptz+interval '1 hour'
     AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_queue qd WHERE qd.record_id=i.record_id)`,[hour,PROJECTOR_VERSION]);

  if(usersOnly){
   await buildUserHour(client,hour);
   await markUserHour(client,hour);
   await this.rewriteDay(client,hour,false);
   return {outcome:'built',hour};
  }
  await client.query(
   `INSERT INTO business_archive.security_audit_dashboard_rollup_hours(hour,rollup_version,projector_version,users_rollup_version) VALUES($1::timestamptz,$2,$3,$4)
    ON CONFLICT(hour) DO UPDATE SET rollup_version=EXCLUDED.rollup_version,projector_version=EXCLUDED.projector_version,users_rollup_version=EXCLUDED.users_rollup_version,built_at=clock_timestamp()`,
   [hour,ROLLUP_VERSION,PROJECTOR_VERSION,USER_ROLLUP_VERSION]);
  await client.query('DELETE FROM business_archive.security_audit_dashboard_rollup WHERE hour=$1::timestamptz',[hour]);
  await client.query('DELETE FROM business_archive.security_audit_dashboard_rollup_users WHERE hour=$1::timestamptz',[hour]);

  for(const selection of rollupSelections){
   for(const mode of ['all','card'] as const){
    // Work detections and card reviews are not part of request-stage statistics and the other way round, so a mode only reads its own rows.
    const {sql,args}=statsStatement(selection,mode);
    await client.query(sql,args);
   }
  }
  const keys=`lv,tenant_id,${cell},seg`;
  await client.query(
   `INSERT INTO business_archive.security_audit_dashboard_rollup(hour,level,tenant_id,${cell},segment,stats)
    SELECT $1::timestamptz,lv,tenant_id,${cell},seg,jsonb_object_agg(d,doc) FROM pg_temp.dashboard_rollup_parts GROUP BY ${keys}`,[hour]);
  await client.query(
   `INSERT INTO business_archive.security_audit_dashboard_rollup_users(hour,tenant_id,account_id,${cell},views)
    SELECT $1::timestamptz,tenant_id,account_id,${cell},bit_or(bit) FROM pg_temp.dashboard_rollup_user_parts GROUP BY tenant_id,account_id,${cell}`,[hour]);
  // The user part of the hour (PG9 design, 3.3) reads the same rows, in the same transaction as the dashboard part.
  await buildUserHour(client,hour);
  await this.rewriteDay(client,hour,true);
  if(dirty.length)await client.query('DELETE FROM business_archive.security_audit_dashboard_rollup_dirty WHERE id=ANY($1::bigint[])',[dirty]);
  return {outcome:'built',hour};
 }

 /**
  * Rewrites the user rows of the Beijing day of `hour` in security_audit_dashboard_user_days from the user rows of its 24 hours, in the
  * transaction that has just rewritten one of them (design C21, unique users). Hours of one day are built under different hour locks, so
  * the day has a lock of its own, taken before anything of the day is read: the statements below (READ COMMITTED, one snapshot each) then see
  * every hour another builder of the day has committed, and the last builder to commit leaves the rows of all of them. A day is written
  * once its 24 hours have a built marker; the summary reads the table only for days whose 24 hours are available, which needs those markers,
  * and the transaction that stores the last of them is one that rewrites the day. The user audit's day tables are rewritten under the same lock
  * (rewriteUserDay); `dashboard` is false for a rebuild of the user part alone, which leaves the dashboard's day table as it is.
  */
 private async rewriteDay(client:PoolClient,hour:string,dashboard:boolean){
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('dashboard_rollup_day:'||(($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date)::text,0))`,[hour]);
  if(dashboard)await this.rewriteDashboardDay(client,hour);
  await rewriteUserDay(client,hour);
 }

 private async rewriteDashboardDay(client:PoolClient,hour:string){
  const day=(await client.query<{start:string;built:string}>(
   `WITH d AS (SELECT date_trunc('day',$1::timestamptz AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS start)
    SELECT ${hourOf('d.start')} AS start,(SELECT count(*) FROM business_archive.security_audit_dashboard_rollup_hours h
     WHERE h.hour>=d.start AND h.hour<d.start+interval '24 hours')::text AS built FROM d`,[hour])).rows[0];
  if(Number(day.built)!==24)return;
  await client.query(
   `DELETE FROM business_archive.security_audit_dashboard_user_days WHERE day=($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date`,[day.start]);
  await client.query(
   `INSERT INTO business_archive.security_audit_dashboard_user_days(day,tenant_id,account_id,${cell},views)
    SELECT ($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date,tenant_id,account_id,${cell},bit_or(views)
    FROM business_archive.security_audit_dashboard_rollup_users WHERE hour>=$1::timestamptz AND hour<$1::timestamptz+interval '24 hours'
    GROUP BY tenant_id,account_id,${cell}`,[day.start]);
 }
}
