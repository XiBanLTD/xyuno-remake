import {approvalTimeColumn} from './work-order-projection.js';
import {workloadSql,workloadDetailSql} from './workload.js';
import type {ListSort} from '../../business/ports/list-sort.js';
import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import type { CreditRequestSnapshot, Workflow, WorkflowSource, WorkflowDomain, WorkflowConfig, SupportOrderLink, WorkOrder, WorkCommand, WorkflowTransaction, WorkflowStore, PersonalWorkbench, WorkloadWindow, WorkloadSnapshot, WorkloadDetailExtras, CaseResultRow, WorkOrderCounts, NoticeKey, NoticePosition, WorkOrderNotice } from '../../business/ports/workflows.js';
import type { JsonObject } from '../../business/ports/case-archive.js';
import { BusinessError } from '../../shared/errors.js';
import { ordinaryCase, orderReviewRoute } from './moderation.js';
const ns='business_archive.';
// Project a short label without adding the full evidence payload to queue responses.
const titleColumn=`left(CASE o.source
        WHEN 'credit_grant' THEN coalesce(nullif(f.evidence->>'account_name',''),f.account_id)
        WHEN 'support' THEN f.evidence->>'subject'
        WHEN 'notice_grant' THEN f.evidence->>'title'
        WHEN 'creator_settlement' THEN CASE f.evidence->>'kind' WHEN 'reverse' THEN '冲正 '||coalesce(nullif(f.evidence#>>'{evidence,title}',''),f.evidence->>'publication_id') ELSE '补结 '||(f.evidence->>'day') END
        WHEN 'payment_review' THEN coalesce(nullif(f.evidence#>>'{evidence,out_trade_no}',''),f.evidence->>'order_id')
        WHEN 'creator' THEN f.evidence->>'statement'
        WHEN 'publication' THEN coalesce(nullif(f.evidence#>>'{snapshot,name}',''),f.evidence->>'name')
        WHEN 'generation' THEN coalesce(nullif(trim(f.evidence->>'input_text'),''),nullif(trim(f.evidence->>'generated_text'),''),f.evidence->>'source_id')
        WHEN 'report' THEN coalesce(nullif(f.evidence#>>'{target_evidence,name}',''),nullif(f.evidence#>>'{target_evidence,text}',''),f.evidence->>'target_id')
    END,100)`;
// Due time follows the processing window frozen in the order's workflow version; no window means no due time.
const dueAt=`(o.created_at + make_interval(hours => (o.config->>'sla_hours')::int))`;
const orderColumns=`o.*,${approvalTimeColumn} AS approved_at,${dueAt} AS due_at,f.account_id,f.status,f.source_version::text,
    ${titleColumn} AS display_title,${orderReviewRoute} AS moderation_review`;
const ordersFrom=`${ns}work_orders o JOIN ${ns}case_files f USING(domain,case_id,attempt_id)`;
// Messages can be appended during review. Keep the immutable first submission in case_files.evidence.
const evidenceColumn=`CASE WHEN o.source='support' THEN f.evidence || jsonb_strip_nulls(jsonb_build_object(
    'messages', f.outcome->'messages', 'ticket_status', f.outcome->'ticket_status'))
    ELSE f.evidence END AS evidence`;
const aiEvidenceColumn=`CASE WHEN o.domain='review' THEN (
        SELECT jsonb_agg(jsonb_build_object('event_id',r.event_id)||r.ai_evidence ORDER BY r.event_id)
        FROM ${ns}received_events r WHERE r.domain='review' AND r.case_id=o.case_id AND r.attempt_id=o.attempt_id
        AND r.ai_evidence IS NOT NULL
    ) END AS ai_evidence`;
const readOrder=(extraColumns='')=>`SELECT ${orderColumns},${evidenceColumn}${extraColumns}
    FROM ${ordersFrom} WHERE o.id=$1 AND ($2::text IS NULL OR o.tenant_id=$2) AND ${ordinaryCase('o')}`;
const pendingFrozenScan=`EXISTS(SELECT 1 FROM business_archive.frozen_moderation_jobs j WHERE o.domain='review'
    AND j.case_id=o.case_id AND j.attempt_id=o.attempt_id AND j.tenant_id=o.tenant_id
    AND j.policy->>'mode'='enforce' AND j.state IN ('pending','claimed','recorded')) AS moderation_pending`;
const scopeFilter=`($1::text IS NULL OR o.tenant_id=$1)
    AND ($2::text IS NULL OR (o.config->'reviewers') ? $2 OR o.assignee=$2) AND ${ordinaryCase('o')}`;
const currentRound=`f.status=(CASE WHEN o.domain='report' THEN 'open' ELSE 'pending' END)
    AND NOT EXISTS (SELECT FROM business_archive.case_files newer WHERE newer.domain=o.domain
        AND newer.case_id=o.case_id AND newer.source_version>f.source_version)`;
const insufficientEvidence=`o.source='generation' AND coalesce(trim(evidence->>'generated_text'),'')='' AND
                jsonb_array_length(coalesce(evidence->'generated_images','[]'))=0 AND
                jsonb_array_length(coalesce(evidence->'generated_audio','[]'))=0 AND coalesce(trim(evidence->>'input_text'),'')='' AND
                jsonb_array_length(coalesce(evidence->'input_images','[]'))=0`;
const workloadFragments={ordersFrom,scopeFilter,currentRound,insufficient:insufficientEvidence,titleColumn};
const openOrder=`o.state IN ('unconfigured','available','assigned') AND ${currentRound}`;
const queues:Record<string,string>={
    team:openOrder,
    focused:`${openOrder} AND ${orderReviewRoute}='focused'`,
    priority:`${openOrder} AND ${orderReviewRoute}='priority'`,
    await_detection:`${openOrder} AND ${orderReviewRoute}='await_detection'`,
    available:`o.state='available' AND (o.config->'reviewers') ? $3 AND ${currentRound}`,
    mine:`o.state='assigned' AND o.assignee=$3 AND ${currentRound}`,
    unassigned:`o.state='unconfigured' AND ${currentRound}`,
    exception:"o.state IN ('executing','unknown','failed','insufficient')",
    completed:"o.state IN ('completed','superseded')",
    overdue:`${openOrder} AND ${dueAt} <= now()`,
    due_soon:`${openOrder} AND ${dueAt} > now() AND ${dueAt} - now() <= make_interval(hours => (o.config->>'sla_hours')::int) * 0.2`,
};
// A notice is read when the actor marked the same order, derived event and history time.
const noticeRead=(row:string)=>`EXISTS (SELECT FROM ${ns}work_order_notice_reads r
    WHERE r.actor_id=$3 AND r.order_id=${row}.order_id AND r.event=${row}.notice AND r.at=${row}.at)`;
// Notices only need the visible/entries/activity part of the workbench CTE; the date window is unused.
const noticeCte=()=>workbenchCte('CURRENT_DATE','CURRENT_DATE');
class Transaction implements WorkflowTransaction {
    constructor(private readonly db:PoolClient){}
    async createCreditRequest(caseId:string,evidence:CreditRequestSnapshot) {
        await this.scope(evidence.tenant_id);
        await this.db.query(`INSERT INTO ${ns}case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence,outcome,status,source_version,recorded_at)
            VALUES('credit_grant',$1,$1,$2,$3,clock_timestamp(),$4,'{}','pending',1,clock_timestamp())`,[caseId,evidence.tenant_id,evidence.account_id,evidence]);
        const {rows:[row]}=await this.db.query<{id:string}>(`SELECT id FROM ${ns}work_orders WHERE domain='credit_grant' AND case_id=$1 AND attempt_id=$1`,[caseId]);
        if(!row) throw Error('Credit request work order missing after insert');
        return row.id;
    }
    async creditRequest(actor:string,key:string,accountId:string,tenant:string|null){
        return (await this.db.query<WorkOrder>(`SELECT ${orderColumns},${evidenceColumn} FROM ${ordersFrom}
            JOIN ${ns}workflow_requests r ON r.target=o.id WHERE r.actor_id=$1 AND r.request_key=$2
            AND o.domain='credit_grant' AND f.account_id=$3 AND ($4::text IS NULL OR o.tenant_id=$4)
            AND f.evidence->>'applicant_id'=$1 AND f.evidence->>'operation_id'=$2`,[actor,key,accountId,tenant])).rows[0];
    }
    async rejectCredit(id:string,reason:string,event:JsonObject){
        await this.db.query(`UPDATE ${ns}work_orders SET conclusion='rejected',action='reject',reason=$2,state='completed',
            revision=revision+1,history=history || $3::jsonb WHERE id=$1`,[id,reason,JSON.stringify([event])]);
    }
    async configuredTenant() {
        const {rows}=await this.db.query<{tenant_id:string}>(`SELECT DISTINCT tenant_id FROM ${ns}workflows LIMIT 2`);
        return rows.length===1 ? rows[0]!.tenant_id : null;
    }
    async prior(actor:string,key:string,fingerprint:string) {
        await this.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['workflow-request:'+actor+':'+key]);
        const {rows:[row]}=await this.db.query(`SELECT fingerprint,target FROM ${ns}workflow_requests WHERE actor_id=$1 AND request_key=$2`,[actor,key]);
        if(row && row.fingerprint!==fingerprint) throw new BusinessError(409,'idempotency_conflict','相同请求键已用于其他操作。');
        return row?.target as string|undefined;
    }
    async receipt(actor:string,key:string,fingerprint:string,target:string) {
        await this.db.query(`INSERT INTO ${ns}workflow_requests VALUES($1,$2,$3,$4)`,[actor,key,fingerprint,target]);
    }
    async flow(id:string,tenant:string|null){
        return (await this.db.query<Workflow>(`SELECT * FROM ${ns}workflows WHERE id=$1 AND ($2::text IS NULL OR tenant_id=$2) FOR UPDATE`,[id,tenant])).rows[0];
    }
    async create(id:string,tenant:string,domain:WorkflowDomain,source:WorkflowSource,config:WorkflowConfig) {
        const r=await this.db.query(`INSERT INTO ${ns}workflows(id,tenant_id,domain,source,draft) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[id,tenant,domain,source,config]);
        return r.rowCount===1;
    }
    async draft(id:string,config:WorkflowConfig) {
        await this.db.query(`UPDATE ${ns}workflows SET draft=$2,revision=revision+1 WHERE id=$1`,[id,config]);
    }
    async scope(tenant:string) {
        await this.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['workflow-scope:'+tenant]);
    }
    async publish(f:Workflow,actor:string){
        await this.scope(f.tenant_id);
        const stamp=(await this.db.query("SELECT date_trunc('milliseconds',clock_timestamp())::text AS at")).rows[0].at;
        await this.db.query(`UPDATE ${ns}workflow_versions SET ended_at=$2 WHERE workflow_id=$1 AND ended_at IS NULL`,[f.id,stamp]);
        await this.db.query(`INSERT INTO ${ns}workflow_versions(workflow_id,version,config,published_by,started_at) VALUES($1,$2,$3,$4,$5)`,[f.id,f.version+1,f.draft,actor,stamp]);
        await this.db.query(`UPDATE ${ns}workflows SET published=draft,enabled=true,version=version+1,revision=revision+1 WHERE id=$1`,[f.id]);
        const assignee=f.draft.reviewers.length===1?f.draft.reviewers[0]:null;
        await this.db.query(`UPDATE ${ns}work_orders o SET workflow_id=$1,version=$2,config=$3,assignee=$4,
            state=CASE WHEN ${insufficientEvidence} THEN 'insufficient'
                WHEN $4::text IS NULL THEN 'available' ELSE 'assigned' END,revision=revision+1,
            history=history || jsonb_build_array(jsonb_build_object('event','configured','at',clock_timestamp(),'assignee',$4::text,'version',$2::int))
            FROM ${ns}case_files c WHERE (o.domain,o.case_id,o.attempt_id)=(c.domain,c.case_id,c.attempt_id)
            AND o.tenant_id=$5 AND o.source=$6 AND o.state='unconfigured'`,[f.id,f.version+1,f.draft,assignee,f.tenant_id,f.source]);
    }
    async disable(f:Workflow){
        await this.scope(f.tenant_id);
        await this.db.query(`UPDATE ${ns}workflow_versions SET ended_at=date_trunc('milliseconds',clock_timestamp()) WHERE workflow_id=$1 AND ended_at IS NULL`,[f.id]);
        await this.db.query(`UPDATE ${ns}workflows SET enabled=false,revision=revision+1 WHERE id=$1`,[f.id]);
    }
    async order(id:string,tenant:string|null){
        return (await this.db.query<WorkOrder>(readOrder(','+aiEvidenceColumn+','+pendingFrozenScan)+' FOR UPDATE OF o',[id,tenant])).rows[0];
    }
    async confirmCheck(id:string,event:JsonObject){
        await this.db.query(`UPDATE ${ns}work_orders SET revision=revision+1, history=history || $2::jsonb WHERE id=$1`,[id,JSON.stringify([event])]);
    }
    async assign(id:string,assignee:string,event:JsonObject){
        await this.db.query(`UPDATE ${ns}work_orders SET assignee=$2,state='assigned',revision=revision+1,history=history || $3::jsonb WHERE id=$1`,[id,assignee,JSON.stringify([event])]);
    }
    async decide(id:string,conclusion:string,action:string,reason:string,command:WorkCommand,operation:string,event:JsonObject){
        await this.db.query(`UPDATE ${ns}work_orders SET conclusion=$2,action=$3,reason=$4,command=$5,operation=$6,state='executing',
            revision=revision+1,history=history || $7::jsonb WHERE id=$1`,[id,conclusion,action,reason,command,operation,JSON.stringify([event])]);
    }
}
// Shared by the workbench snapshot and the ranged trend so both count pending/handled identically.
const actorInHistory=(row:string)=>`(${row}.assignee=$3 OR ${row}.history @> jsonb_build_array(jsonb_build_object('actor',$3::text))
                OR ${row}.history @> jsonb_build_array(jsonb_build_object('assignee',$3::text))
                OR ${row}.history @> jsonb_build_array(jsonb_build_object('previous',$3::text)))`;
const workbenchCte=(from:string,to:string)=>`visible AS (
            -- Only rows that can count: the mine/available queues, or orders the actor appears in (entries below).
            SELECT o.id,o.source,o.created_at,o.conclusion,o.history,o.assignee,o.state,${titleColumn} AS display_title,
                (${insufficientEvidence}) AS insufficient,(${queues.mine}) AS mine,(${queues.available}) AS available,
                ${actorInHistory('o')} AS involved
            FROM ${ordersFrom} WHERE ${scopeFilter} AND (o.state IN ('assigned','available') OR ${actorInHistory('o')})
        ), entries AS (
            SELECT v.id AS order_id,v.display_title AS title,v.insufficient,v.assignee,v.state,h.seq,h.e->>'event' AS kind,
                (h.e->>'at')::timestamptz AS at,h.e->>'actor' AS actor,h.e->>'assignee' AS recipient,
                h.e->>'previous' AS previous,h.e->>'conclusion' AS conclusion
            FROM visible v CROSS JOIN LATERAL jsonb_array_elements(v.history) WITH ORDINALITY h(e,seq)
            -- Only orders the actor appears in can yield activity or ownership rows; skip expanding the rest.
            WHERE v.involved
        ), activity AS (
            SELECT *,CASE
                WHEN recipient=$3 AND kind IN ('received','configured') THEN 'assigned'
                WHEN kind='assign' AND recipient=$3 AND previous IS DISTINCT FROM recipient
                    THEN CASE WHEN previous IS NULL THEN 'assigned' ELSE 'transferred_in' END
                WHEN kind='assign' AND previous=$3 AND recipient<>previous THEN 'transferred_out'
                WHEN assignee=$3 AND kind=state AND kind IN ('failed','unknown') THEN kind
            END AS notice
            FROM entries WHERE actor=$3 OR recipient=$3 OR previous=$3
                OR (assignee=$3 AND state IN ('failed','unknown') AND kind=state)
        ), ownership AS MATERIALIZED (
            -- Read once per trend day; materialize so the window runs once.
            SELECT at,lead(at) OVER (PARTITION BY order_id ORDER BY at,seq) AS next_at,
                kind IN ('received','configured','claim','assign') AND recipient=$3 AS mine
            FROM entries
            WHERE NOT insufficient AND kind IN ('received','configured','claim','assign','decide','superseded','completed')
        ), day AS (
            SELECT ${to} AS d,${from} AS d0
        ), days AS (
            SELECT date::date AS date,((date::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai') AS cutoff
            FROM day,generate_series(d0,d,interval '1 day') AS date
        ), daily_handled AS (
            SELECT (at AT TIME ZONE 'Asia/Shanghai')::date AS date,count(DISTINCT order_id)::int AS handled
            FROM activity,day WHERE actor=$3 AND kind IN ('check','check_issue','check_resolved','decide')
                AND at >= (d0::timestamp AT TIME ZONE 'Asia/Shanghai') AND at < ((d+1)::timestamp AT TIME ZONE 'Asia/Shanghai')
            GROUP BY 1
        ), trend AS (
            SELECT to_char(days.date,'YYYY-MM-DD') AS day,coalesce(daily_handled.handled,0) AS handled,
                (SELECT count(*)::int FROM ownership WHERE mine AND at < cutoff AND (next_at IS NULL OR next_at >= cutoff)) AS pending
            FROM days LEFT JOIN daily_handled USING(date)
        )`;
export class PgWorkflowStore implements WorkflowStore {
    /** readTimeoutMs is set only by the business-admin composition root; other roles leave it unset. */
    constructor(private readonly db:Database,private readonly readTimeoutMs?:number){}
    transaction<T>(fn:(tx:WorkflowTransaction)=>Promise<T>){return this.db.transaction(c=>fn(new Transaction(c)));}
    async supportCandidateTenants(tenants:string[],actor:string) {
        const result=await this.db.query<{tenant_id:string}>(`SELECT tenant_id FROM ${ns}workflows
            WHERE source='support' AND enabled AND tenant_id=ANY($1::text[]) AND (published->'reviewers') ? $2`,[tenants,actor]);
        return result.rows.map(row=>row.tenant_id);
    }
    async supportLinks(ids:string[],tenant:string|null,viewer:string|null,attempt?:string) {
        return (await this.db.query<SupportOrderLink>(`SELECT o.case_id,o.attempt_id,o.tenant_id,o.id AS work_order_id,o.state AS work_order_state,
            CASE WHEN o.state='completed' THEN o.conclusion END AS work_order_conclusion,
            CASE WHEN o.state='completed' THEN o.reason END AS work_order_reason,
            ${approvalTimeColumn} AS approved_at,
            ($3::text IS NULL OR coalesce((config->'reviewers') ? $3,false) OR coalesce(assignee=$3,false)) AS can_open_work_order
            FROM ${ordersFrom} WHERE o.domain='support' AND o.case_id=ANY($1::text[]) AND ($2::text IS NULL OR o.tenant_id=$2)
            AND CASE WHEN $4::text IS NOT NULL THEN o.attempt_id=$4 ELSE NOT EXISTS (
                SELECT FROM ${ns}case_files next WHERE next.domain=f.domain AND next.case_id=f.case_id
                AND next.source_version>f.source_version) END`,
            [ids,tenant,viewer,attempt??null])).rows;
    }
    async flows(tenant:string|null,cursor:string,limit:number){
        return (await this.db.query<Workflow>(`SELECT * FROM ${ns}workflows WHERE ($1::text IS NULL OR tenant_id=$1) AND id>$2 ORDER BY id LIMIT $3`,[tenant,cursor,limit])).rows;
    }
    async order(id:string,tenant:string|null){return (await this.db.query<WorkOrder>(readOrder(','+aiEvidenceColumn),[id,tenant])).rows[0];}
    async generationCaseResults(tenant:string,ids:string[]) {
        return (await this.db.query<Pick<CaseResultRow,'case_id'|'order_id'|'state'|'conclusion'>>(`SELECT
            f.case_id,o.id AS order_id,o.state,o.conclusion
            FROM ${ns}case_files f LEFT JOIN ${ns}work_orders o ON (o.domain,o.case_id,o.attempt_id)=(f.domain,f.case_id,f.attempt_id)
            WHERE f.domain='review' AND f.tenant_id=$1 AND f.case_id=ANY($2::text[]) AND f.attempt_id=f.case_id`,[tenant,ids])).rows;
    }
    async caseResult(domain:string,caseId:string,attemptId:string|null,tenant:string|null){
        // Without an attempt the newest submitted round answers; its order may not exist yet.
        const {rows:[row]}=await this.db.query<CaseResultRow>(`SELECT f.domain,f.case_id,f.attempt_id,f.status AS case_status,f.submitted_at::text AS submitted_at,
                o.id AS order_id,o.state,o.conclusion,o.action,o.reason,
                (SELECT e->>'at' FROM jsonb_array_elements(o.history) WITH ORDINALITY h(e,seq) WHERE e->>'event'='decide' ORDER BY seq DESC LIMIT 1) AS decided_at
            FROM ${ns}case_files f LEFT JOIN ${ns}work_orders o ON (o.domain,o.case_id,o.attempt_id)=(f.domain,f.case_id,f.attempt_id)
            WHERE f.domain=$1 AND f.case_id=$2 AND ($3::text IS NULL OR f.attempt_id=$3)
            AND ($4::text IS NULL OR f.tenant_id=$4)
            ORDER BY f.source_version DESC LIMIT 1`,[domain,caseId,attemptId,tenant]);
        return row;
    }
    async orders(tenant:string|null,viewer:string|null,domain:string,source:string,queue:string,actor:string,cursor:string,limit:number,order?:ListSort,states='',conclusions='',activityDate=''){
        const filterStart = order ? 9 : 8;
        const activityQueue = ['handled','reviewed'].includes(queue);
        const activityArgs = activityQueue ? [activityDate] : [];
        const activityFilter = activityQueue ? `EXISTS (
            SELECT FROM jsonb_array_elements(o.history) e
            WHERE e->>'actor'=$3 AND e->>'event' IN (${queue==='reviewed' ? "'decide'" : "'check','check_issue','check_resolved','decide'"})
                AND ($${filterStart+2}='' OR ((e->>'at')::timestamptz >= (nullif($${filterStart+2},'')::date::timestamp AT TIME ZONE 'Asia/Shanghai')
                    AND (e->>'at')::timestamptz < ((nullif($${filterStart+2},'')::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')))
        )` : 'true';
        const facets = `${activityFilter} AND ($${filterStart}='' OR o.state=ANY(string_to_array($${filterStart},',')))
            AND ($${filterStart+1}='' OR COALESCE(o.conclusion,'undecided')=ANY(string_to_array($${filterStart+1},',')))`;
        if(order) {
            const field = {state:'o.state',conclusion:'o.conclusion',created_at:'o.created_at'}[order.field];
            if(!field) throw new Error('Unknown work order sort field');
            const direction = order.direction==='asc'?'ASC':'DESC', op=order.direction==='asc'?'>':'<';
            const cast=order.field==='created_at'?'timestamptz':'text';
            const seek=`($6::text IS NULL OR ($7::${cast} IS NULL AND ${field} IS NULL AND o.id ${op} $6::text)
                OR ($7::${cast} IS NOT NULL AND (${field} IS NULL OR (${field},o.id) ${op} ($7::${cast},$6::text))))`;
            return (await this.db.query<WorkOrder>(`SELECT ${orderColumns},${field}::text AS sort_value FROM ${ordersFrom}
                WHERE ${scopeFilter} AND $3::text IS NOT NULL AND ($4='' OR o.domain=$4) AND ($5='' OR o.source=$5)
                AND ${facets} AND (${queues[queue]??'true'}) AND ${seek} ORDER BY ${field} ${direction} NULLS LAST,o.id ${direction} LIMIT $8`,
                [tenant,viewer,actor,domain,source,order.after?.id??null,order.after?.value??null,limit,states,conclusions,...activityArgs])).rows;
        }
        return (await this.db.query<WorkOrder>(`SELECT ${orderColumns} FROM ${ordersFrom}
            WHERE ${scopeFilter} AND $3::text IS NOT NULL AND ($4='' OR o.domain=$4) AND ($5='' OR o.source=$5)
            AND o.id>$6 AND ${facets} AND (${queues[queue]??'true'}) ORDER BY o.id LIMIT $7`,
            [tenant,viewer,actor,domain,source,cursor,limit,states,conclusions,...activityArgs])).rows;
    }
    async summary(tenant:string|null,viewer:string|null,actor:string){
        type Counts={source:WorkflowSource;team:number;mine:number;available:number;unassigned:number;exception:number};
        const columns=['team','mine','available','unassigned','exception'].map(key=>
            `count(*) FILTER (WHERE ${queues[key]})::int AS ${key}`).join(',');
        return (await this.db.query<Counts>(`SELECT o.source,${columns} FROM ${ordersFrom}
            WHERE ${scopeFilter} AND o.state NOT IN ('superseded','completed') GROUP BY o.source`,[tenant,viewer,actor])).rows;
    }
    async notices(tenant:string|null,viewer:string|null,actor:string,after:NoticePosition|null,limit:number,filter:{unread:boolean;event:string;q:string}){
        const {rows}=await this.db.query<WorkOrderNotice & {seq:string}>(`WITH ${noticeCte()}
        SELECT order_id,title,notice AS event,to_jsonb(at)#>>'{}' AS at,seq::text AS seq,${noticeRead('activity')} AS read
        FROM activity WHERE notice IS NOT NULL AND (NOT $7::boolean OR NOT ${noticeRead('activity')})
            AND ($4::timestamptz IS NULL OR (at,order_id,seq) < ($4::timestamptz,$5::text,$6::bigint))
            AND ($9='' OR notice=$9) AND ($10='' OR position(lower($10) in lower(coalesce(title,'')||chr(10)||order_id))>0)
        ORDER BY at DESC,order_id DESC,seq DESC LIMIT $8`,
            [tenant,viewer,actor,after?.at??null,after?.order_id??null,after?.seq??null,filter.unread,limit,filter.event,filter.q]);
        return rows;
    }
    async purgeNoticeReads(days:number){
        return (await this.db.query(`DELETE FROM ${ns}work_order_notice_reads WHERE read_at < clock_timestamp() - make_interval(days => $1)`,[days])).rowCount ?? 0;
    }
    async markNoticesRead(tenant:string|null,viewer:string|null,actor:string,mark:{items:NoticeKey[]}|{before:string}){
        // Only notices the actor can currently see are recorded; repeats leave the existing mark.
        const match='items' in mark
            ? `JOIN jsonb_to_recordset($4::jsonb) k(order_id text,event text,at timestamptz)
                ON k.order_id=a.order_id AND k.event=a.notice AND k.at=a.at`
            : `WHERE a.at <= $4::timestamptz`;
        const result=await this.db.query(`WITH ${noticeCte()}
        INSERT INTO ${ns}work_order_notice_reads(actor_id,order_id,event,at)
        SELECT DISTINCT $3,a.order_id,a.notice,a.at FROM activity a ${match} ${'items' in mark ? 'WHERE' : 'AND'} a.notice IS NOT NULL
        ON CONFLICT DO NOTHING`,[tenant,viewer,actor,'items' in mark ? JSON.stringify(mark.items) : mark.before]);
        return result.rowCount ?? 0;
    }
    async counts(tenant:string|null,viewer:string|null,actor:string,domain:string,source:string,states:string,conclusions:string,activityDate:string){
        // Same scope, domain/source and facet predicates as orders(); each queue becomes one FILTER over a single scan.
        const activity=(events:string)=>`EXISTS (
            SELECT FROM jsonb_array_elements(o.history) e
            WHERE e->>'actor'=$3 AND e->>'event' IN (${events})
                AND ($8='' OR ((e->>'at')::timestamptz >= (nullif($8,'')::date::timestamp AT TIME ZONE 'Asia/Shanghai')
                    AND (e->>'at')::timestamptz < ((nullif($8,'')::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')))
        )`;
        // The current-round check is a correlated lookup; evaluate it once per row below instead of once per queue.
        const once=(condition:string)=>condition.replaceAll(currentRound,'o.current_round');
        const filters:Record<keyof WorkOrderCounts,string>={all:'true',team:queues.team!,available:queues.available!,mine:queues.mine!,
            unassigned:queues.unassigned!,exception:queues.exception!,completed:queues.completed!,due_soon:queues.due_soon!,overdue:queues.overdue!,
            handled:activity("'check','check_issue','check_resolved','decide'"),reviewed:activity("'decide'")};
        const columns=Object.entries(filters).map(([key,condition])=>`count(*) FILTER (WHERE ${once(condition)})::int AS ${key}`).join(',');
        // OFFSET 0 keeps the subquery from being flattened back into repeated per-queue evaluations.
        const {rows:[row]}=await this.db.query<WorkOrderCounts>(`SELECT ${columns} FROM (
            SELECT o.state,o.assignee,o.config,o.created_at,o.history,(${currentRound}) AS current_round FROM ${ordersFrom}
            WHERE ${scopeFilter} AND $3::text IS NOT NULL AND ($4='' OR o.domain=$4) AND ($5='' OR o.source=$5)
            AND ($6='' OR o.state=ANY(string_to_array($6,',')))
            AND ($7='' OR COALESCE(o.conclusion,'undecided')=ANY(string_to_array($7,',')))
            OFFSET 0) o`,
            [tenant,viewer,actor,domain,source,states,conclusions,activityDate]);
        return row!;
    }
    async workload(tenant:string|null,window:WorkloadWindow,source:string){
        return this.db.transaction(async client=>{
            const {rows:[row]}=await client.query<WorkloadSnapshot>(workloadSql(workloadFragments),[tenant,null,window.from,window.to,source]);
            return row;
        },{readOnlySnapshot:true,statementTimeoutMs:this.readTimeoutMs});
    }
    async workloadDetail(tenant:string|null,window:WorkloadWindow,source:string,admin:string){
        const sql=workloadDetailSql(workloadFragments),args=[tenant,null,window.from,window.to,source,admin];
        // One snapshot on one connection; the three statements run in sequence, each under the statement timeout.
        return this.db.transaction(async client=>{
            const bySource=await client.query(sql.bySource,args),holding=await client.query(sql.holding,args),recent=await client.query(sql.recent,args);
            return {by_source:bySource.rows,holding:holding.rows,recent:recent.rows} as WorkloadDetailExtras;
        },{readOnlySnapshot:true,statementTimeoutMs:this.readTimeoutMs});
    }
    async workbench(tenant:string|null,viewer:string|null,actor:string){
        // One snapshot for the full counts, bounded previews and actor-specific audit events.
        const result=await this.db.query<PersonalWorkbench>(`WITH ${workbenchCte("(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - 7","(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - 1")}
        , yesterday AS (
            SELECT count(DISTINCT order_id) FILTER (WHERE actor=$3 AND kind='claim')::int AS claimed,
                count(DISTINCT order_id) FILTER (WHERE notice IN ('assigned','transferred_in'))::int AS assigned,
                count(DISTINCT order_id) FILTER (WHERE actor=$3 AND kind IN ('check','check_issue','check_resolved','decide'))::int AS handled,
                count(DISTINCT order_id) FILTER (WHERE actor=$3 AND kind='decide')::int AS reviewed,
                ${['approved','rejected','upheld','dismissed'].map(c=>
                    `count(DISTINCT order_id) FILTER (WHERE actor=$3 AND kind='decide' AND conclusion='${c}')::int AS ${c}`).join(',')}
            FROM activity,day WHERE at >= (d::timestamp AT TIME ZONE 'Asia/Shanghai')
                AND at < ((d+1)::timestamp AT TIME ZONE 'Asia/Shanghai')
        )
        SELECT ${['mine','available'].map(q=>`
            (SELECT count(*)::int FROM visible WHERE ${q}) AS ${q}_count,
            ARRAY(SELECT to_jsonb(v) FROM (SELECT p.id,p.source,p.display_title,p.created_at,
                    (SELECT ${approvalTimeColumn} FROM (SELECT p.conclusion,p.history) o) AS approved_at
                FROM (SELECT * FROM visible WHERE ${q} ORDER BY created_at,id LIMIT 5) p ORDER BY p.created_at,p.id) v) AS ${q}`).join(',')},
            ARRAY(SELECT jsonb_build_object('order_id',order_id,'title',title,'event',notice,'at',at,'read',${noticeRead('activity')})
                FROM activity WHERE notice IS NOT NULL ORDER BY at DESC,order_id,seq DESC LIMIT 8) AS messages,
            (SELECT count(*)::int FROM activity WHERE notice IS NOT NULL AND NOT ${noticeRead('activity')}) AS unread_count,
            ARRAY(SELECT jsonb_build_object('order_id',order_id,'title',title,'event',kind,'at',at,'conclusion',conclusion)
                FROM activity WHERE actor=$3 AND kind IN ('claim','assign','check','check_issue','check_resolved','decide')
                ORDER BY at DESC,order_id,seq DESC LIMIT 8) AS recent,
            ARRAY(SELECT to_jsonb(trend) FROM trend ORDER BY trend.day) AS trend,
            to_jsonb(yesterday) || jsonb_build_object('date',to_char(day.d,'YYYY-MM-DD')) AS yesterday
        FROM yesterday,day`,[tenant,viewer,actor]);
        return result.rows[0];
    }
    async workbenchTrend(tenant:string|null,viewer:string|null,actor:string,window:WorkloadWindow){
        const result=await this.db.query<{day:string;pending:number;handled:number}>(`WITH ${workbenchCte('$4::date','$5::date')}
        SELECT * FROM trend ORDER BY day`,[tenant,viewer,actor,window.from,window.to]);
        return result.rows;
    }
    async finish(id:string,state:'failed'|'unknown'|'completed',message:string|null,result:unknown){
        // A committed Client event may have closed the order before the HTTP body arrived.
        if(state==='completed' && result!=null)
            await this.db.query(`UPDATE ${ns}work_orders SET result=$2 WHERE id=$1 AND state='completed' AND (result IS NULL OR result ? 'archive_receipt')`,[id,JSON.stringify(result)]);
        await this.db.query(`UPDATE ${ns}work_orders SET state=$2,error=$3,result=$4,revision=revision+1,
            history=history || jsonb_build_array(jsonb_build_object('event',$2::text,'message',$3::text,'at',clock_timestamp()))
            WHERE id=$1 AND state IN ('executing','unknown','failed')`,[id,state,message,result==null?null:JSON.stringify(result)]);
    }
}
