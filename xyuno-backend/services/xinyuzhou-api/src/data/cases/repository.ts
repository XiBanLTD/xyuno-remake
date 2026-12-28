import {approvalTimeColumn} from './work-order-projection.js';
import {orderedSql} from '../list-sort.js';
import type {ListSort} from '../../business/ports/list-sort.js';
import { and, asc, desc, eq, getTableColumns, gt, inArray, ne, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Database } from '../database.js';
import { withOrm } from '../orm.js';
import { caseFiles as f, received, decisions as d } from './schema.js';
import { caseEvidenceDigest,type CaseArchiveEvent } from '../../shared/case-archive.js';
import type { CaseStore, CaseDomain, ArchivedCase, CaseCommand, CaseModeration, CaseSearch, JsonObject } from '../../business/ports/case-archive.js';
import { BusinessError } from '../../shared/errors.js';
import { caseModerationRows,ordinaryCase,saveRestrictedCase } from './moderation.js';
import { enqueueFrozenModeration } from './frozen-moderation.js';
import type { FrozenPolicy } from '../../business/ports/frozen-moderation.js';
function assertConflict(ok:unknown,code:string,message:string):asserts ok {
    if(!ok) throw new BusinessError(409,code,message);
}

// A queue/detail must not fall back to an older, visible attempt when the current one is restricted.
const currentRound=sql`NOT EXISTS(SELECT FROM business_archive.case_files newer
    WHERE newer.domain=case_files.domain AND newer.case_id=case_files.case_id AND newer.source_version>case_files.source_version)`;
const ordinary=sql.raw(ordinaryCase('case_files'));
const visibleTo=(viewer?:string)=>viewer ? sql`NOT EXISTS(SELECT 1 FROM business_archive.work_orders guard_order
    WHERE guard_order.domain=case_files.domain AND guard_order.case_id=case_files.case_id AND guard_order.attempt_id=case_files.attempt_id
    AND guard_order.assignee IS DISTINCT FROM ${viewer} AND NOT coalesce((guard_order.config->'reviewers') ? ${viewer},false))` : undefined;
const caseWithOrder={...getTableColumns(f),
    structured_bytes:sql<string|null>`CASE WHEN ${f.domain}='review' THEN octet_length((${f.evidence}->'snapshot')::text)::text END`.as('structured_bytes'),work_order_id:sql<string|null>`(SELECT o.id FROM business_archive.work_orders o WHERE
    o.domain=case_files.domain AND o.case_id=case_files.case_id AND o.attempt_id=case_files.attempt_id)`.as('work_order_id'),
    approved_at:sql<string|null>`(SELECT ${sql.raw(approvalTimeColumn)} FROM business_archive.work_orders o WHERE
        o.domain=case_files.domain AND o.case_id=case_files.case_id AND o.attempt_id=case_files.attempt_id)`.as('approved_at')};
const toCase = (r: typeof f.$inferSelect): ArchivedCase => ({...r, source_version:r.source_version.toString()});
export class PgCaseStore implements CaseStore {
    constructor(private readonly db: Database) {}
    async publishedOrders(reviewIds:string[],tenant:string|null,viewer?:string) {
        return (await this.db.query<{review_id:string;work_order_id:string}>(`SELECT case_id AS review_id,id AS work_order_id
            FROM business_archive.work_orders o
            WHERE domain='review' AND source='publication' AND case_id=attempt_id AND case_id=ANY($1::text[])
            AND state='completed' AND conclusion='approved' AND ($2::text IS NULL OR tenant_id=$2)
            AND ${ordinaryCase('o')}
            AND ($3::text IS NULL OR assignee=$3 OR (config->'reviewers') ? $3)`,[reviewIds,tenant,viewer??null])).rows;
    }
    receive(event: CaseArchiveEvent, digest: string, moderation?: CaseModeration, policy?:FrozenPolicy) {
        return this.db.transaction(async client => {
            const orm = drizzle(client), v = BigInt(event.version);
            // Serialize all rounds of one external id, including re-submission.
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [event.domain + ':' + event.case_id]);
            const identity = and(eq(f.domain,event.domain),eq(f.case_id,event.case_id),eq(f.attempt_id,event.attempt_id));
            if(event.ai_evidence || event.status==='exposure_observed') {
                const [item]=await orm.select({tenant_id:f.tenant_id,account_id:f.account_id,evidence:f.evidence,status:f.status}).from(f).where(identity);
                if(!item) throw new BusinessError(503,'case_archive_not_ready','审核轮次尚未归档。');
                assertConflict(item.tenant_id===event.tenant_id && item.account_id===event.account_id,
                    'archive_identity_conflict','案卷归属不一致。');
                if(event.status==='exposure_observed' && item.status!=='approved'){
                    if(item.status==='pending') throw new BusinessError(503,'case_archive_not_ready','人工终审凭据尚未归档。');
                    throw new BusinessError(409,'archive_exposure_conflict','交付回执没有对应的生效审核结论。');
                }
                if(moderation) assertConflict(moderation.frozen_digest===caseEvidenceDigest(item.evidence),
                    'case_frozen_digest_conflict','审核分流证据与冻结案卷不一致。');
            }
            const [accepted] = await orm.insert(received).values({event_id:event.event_id, digest, domain:event.domain,
                case_id:event.case_id, attempt_id:event.attempt_id, source_version:v,
                ai_evidence:event.ai_evidence?{recorded_at:event.recorded_at,evidence:event.ai_evidence,
                    ...(moderation && {routing:{...moderation.route,mode:moderation.mode}})}:null
            }).onConflictDoNothing().returning({id:received.event_id});
            if (!accepted) {
                const [prior] = await orm.select().from(received).where(eq(received.event_id,event.event_id));
                assertConflict(prior?.digest === digest,'archive_event_conflict','同一事件或版本的材料不一致。');
            }
            if(event.ai_evidence) {
                if(accepted && moderation?.route.review==='restricted') await saveRestrictedCase(client,event,moderation);
                if(accepted && moderation?.route.review==='restricted') await client.query(
                    'SELECT business_archive.refresh_case_moderation_alert($1,$2,$3)',[event.tenant_id,event.case_id,event.attempt_id]);
                return;
            }
            if(event.status==='exposure_observed') {
                if(!accepted) return;
                const values=[event.tenant_id,event.case_id,event.attempt_id,event.recorded_at,event.event_id];
                await client.query(`INSERT INTO business_archive.moderation_outcome_evidence
                    (tenant_id,case_id,attempt_id,kind,occurred_at,evidence_id) VALUES($1,$2,$3,'exposure',$4,$5)
                    ON CONFLICT DO NOTHING`,values);
                await client.query(`INSERT INTO business_archive.moderation_outcome_evidence
                    (tenant_id,case_id,attempt_id,kind,occurred_at,evidence_id)
                    SELECT $1,$2,$3,'guardrail_bypass',$4,$5 WHERE EXISTS (
                        SELECT 1 FROM business_archive.frozen_moderation_jobs j WHERE j.tenant_id=$1 AND j.case_id=$2 AND j.attempt_id=$3
                        AND j.created_at<=$4 AND j.policy->>'mode'='enforce' AND j.state<>'cancelled'
                    ) AND NOT EXISTS (
                        SELECT 1 FROM business_archive.received_events mr WHERE mr.domain='review' AND mr.case_id=$2
                        AND mr.attempt_id=$3 AND mr.ai_evidence#>>'{routing,coverage}'='complete'
                        AND mr.ai_evidence#>>'{routing,mode}'='enforce' AND (mr.ai_evidence->>'recorded_at')::timestamptz<=$4
                    ) ON CONFLICT DO NOTHING`,values);
                await client.query('SELECT business_archive.refresh_case_moderation_alert($1,$2,$3)',values.slice(0,3));
                return;
            }
            const target=event.evidence.target_evidence as {redacted?:boolean;text_sha256?:string}|undefined;
            if(event.domain==='report' && target?.redacted===true && target.text_sha256) {
                // Erasure survives delayed event replay and cannot restore the removed text.
                await orm.update(f).set({evidence:sql`jsonb_set(${f.evidence},'{target_evidence}',${JSON.stringify({
                    text_sha256:target.text_sha256,redacted:true})}::jsonb)`}).where(and(identity,eq(f.tenant_id,event.tenant_id),
                    eq(f.account_id,event.account_id),sql`${f.evidence}#>>'{target_evidence,text_sha256}'=${target.text_sha256}`));
            }
            if(!accepted) return;
            if(event.operation) {
                // C emits this operation only from its committed command transaction.
                await orm.update(d).set({state:'applied',updated_at:sql`clock_timestamp()`,
                    result:sql`coalesce(${d.result},${JSON.stringify({archive_receipt:event.event_id,source_version:event.version,status:event.status})}::jsonb)`})
                    .where(and(eq(d.domain,event.domain),eq(d.case_id,event.case_id),eq(d.attempt_id,event.attempt_id),
                        eq(d.operation,event.operation),inArray(d.state,['sending','unknown'])));
            }
            const [existing] = await orm.select().from(f).where(identity).for('update');
            if (!existing) {
                await orm.insert(f).values({domain:event.domain,case_id:event.case_id,attempt_id:event.attempt_id,
                    tenant_id:event.tenant_id, account_id:event.account_id,evidence:event.evidence,outcome:event.outcome,
                    status:event.status,source_version:v,submitted_at:event.submitted_at,recorded_at:event.recorded_at});
                if(policy) await enqueueFrozenModeration(client,event,policy);
                return;
            }
            assertConflict(existing.tenant_id===event.tenant_id && existing.account_id===event.account_id,
                'archive_identity_conflict','案卷归属不一致。');
            if (existing.source_version >= v) return;
            // Preserve the submission material, even when later changes include a different current row.
            await orm.update(f).set({status:event.status,source_version:v,outcome:event.outcome,recorded_at:event.recorded_at}).where(identity);
        });
    }
    history(domain:CaseDomain,id:string,tenant:string|null,cursor:string,limit:number,viewer?:string) {
        return withOrm(this.db,async orm=>(await orm.select().from(f).where(and(eq(f.domain,domain),eq(f.case_id,id),
            tenant===null?undefined:eq(f.tenant_id,tenant),gt(f.attempt_id,cursor),visibleTo(viewer),ordinary))
            .orderBy(f.attempt_id).limit(limit)).map(toCase));
    }
    decisions(domain:CaseDomain,id:string,attempts:string[],tenant:string|null) {
        return withOrm(this.db,orm=>orm.select({attempt_id:d.attempt_id,actor_id:d.actor_id,actor_role:d.actor_role,
            instruction:d.instruction,state:d.state,decided_at:d.updated_at}).from(d).innerJoin(f,
            and(eq(d.domain,f.domain),eq(d.case_id,f.case_id),eq(d.attempt_id,f.attempt_id)))
            .where(and(eq(f.domain,domain),eq(f.case_id,id),inArray(f.attempt_id,attempts),
                tenant===null?undefined:eq(f.tenant_id,tenant))).orderBy(d.id));
    }
    async current(domain:CaseDomain,id:string,tenant:string|null,viewer?:string) {
        return withOrm(this.db,async orm => {
            const [item] = await orm.select(caseWithOrder).from(f).where(and(eq(f.domain,domain),eq(f.case_id,id),currentRound,visibleTo(viewer),ordinary,
                tenant===null?undefined:eq(f.tenant_id,tenant))).orderBy(desc(f.source_version)).limit(1);
            return item && item.status!=='deleted' ? toCase(item) : undefined;
        });
    }
    list(domain:CaseDomain,tenant:string|null,cursor:string,status:string,limit:number,viewer?:string,order?:ListSort,visibility = '',targetType = '',search?:CaseSearch) {
        return withOrm(this.db,async orm => {
            // Choose the current creator round before filtering by its approval state.
            const current = orm.selectDistinctOn([f.case_id],caseWithOrder).from(f).where(and(eq(f.domain,domain),currentRound,visibleTo(viewer),ordinary,
                tenant===null?undefined:eq(f.tenant_id,tenant),order ? undefined : gt(f.case_id,cursor)))
                .orderBy(f.case_id,desc(f.source_version)).as('current');
            const archivedKey = () => {
                if (!order) return sql`${current.case_id}`;
                const field=order.field;
                if (field==='structured_bytes') return sql`${current.structured_bytes}::bigint`;
                if (field==='name') return sql`${current.evidence}#>>'{snapshot,name}'`;
                if (field==='status' || field==='review_status') return sql`${current.status}`;
                if (field==='account_id') return sql`${current.account_id}`;
                const value=sql`${current.evidence}->>${field}`;
                if (field==='created_at') return sql`(${value})::timestamptz`;
                if (field==='amount') return sql`(${value})::bigint`;
                return value;
            };
            const sorted = order && orderedSql(order,archivedKey(),sql`${current.case_id}`);
            const rows = await orm.select({domain:current.domain,case_id:current.case_id,attempt_id:current.attempt_id,
                tenant_id:current.tenant_id,account_id:current.account_id,evidence:current.evidence,
                outcome:current.outcome,status:current.status,source_version:current.source_version,
                submitted_at:current.submitted_at,recorded_at:current.recorded_at,
                structured_bytes:current.structured_bytes,work_order_id:current.work_order_id,approved_at:current.approved_at,
                ...(sorted && {sort_value:sorted.value.as('sort_value')})}).from(current).where(and(ne(current.status,'deleted'),
                sorted?.seek,status ? inArray(current.status,status.split(',')) : undefined,
                targetType ? inArray(sql`${current.evidence}->>'target_type'`,targetType.split(',')) : undefined,
                visibility ? inArray(sql`${current.evidence}->>'requested_visibility'`,visibility.split(',')) : undefined,
                // Candidates only: lower() follows the database locale, so the service re-checks every row with JS toLowerCase.
                search ? sql`(strpos(lower(concat_ws(' ',${current.evidence}#>>'{snapshot,name}',${current.case_id},${current.evidence}->>'work_id',
                    ${current.evidence}->>'publication_id',${current.account_id})),lower(${search.text}::text))>0
                    OR ${current.account_id}=ANY(${sql.param([...search.accountIds])}::text[]))` : undefined,domain==='review'?
                    sql`${current.evidence}->>'requested_visibility' IN ('public','unlisted')`:undefined))
                .orderBy(...(sorted?.keys ?? [asc(current.case_id)])).limit(limit);
            return rows.map(toCase);
        });
    }
    reserve(item:ArchivedCase, command:CaseCommand) {
        return this.db.transaction(async client => {
            const orm=drizzle(client);
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[item.domain+':'+item.case_id]);
            const [latest] = await orm.select().from(f).where(and(eq(f.domain,item.domain),eq(f.case_id,item.case_id)))
                .orderBy(desc(f.source_version)).limit(1);
            assertConflict(latest?.attempt_id===item.attempt_id && latest.status!=='deleted','case_superseded','本次申请已失效。');
            if(item.domain==='review') {
                const {rows:[routing]}=await client.query<{restricted:boolean;has_enforced_evidence:boolean;ready:boolean;awaiting:boolean}>(
                    `SELECT coalesce(bool_or(mr.ai_evidence#>>'{routing,level}'='R4'),false) AS restricted,
                        count(*) FILTER(WHERE mr.ai_evidence#>>'{routing,mode}' IS DISTINCT FROM 'observe')>0 AS has_enforced_evidence,
                        coalesce(bool_or(mr.ai_evidence#>>'{routing,coverage}'='complete' AND mr.ai_evidence#>>'{routing,mode}' IS DISTINCT FROM 'observe'),false) AS ready,
                        EXISTS(SELECT 1 FROM business_archive.frozen_moderation_jobs j WHERE j.case_id=$2 AND j.attempt_id=$3
                          AND j.tenant_id=$4 AND j.policy->>'mode'='enforce' AND j.state IN ('pending','claimed','recorded')) AS awaiting
                    ${caseModerationRows}
                    AND mr.domain=$1 AND mr.case_id=$2 AND mr.attempt_id=$3`,
                    [item.domain,item.case_id,item.attempt_id,item.tenant_id]);
                assertConflict(!routing.restricted,'case_restricted','该审核轮次已进入受限专审。');
                const approving=(command.body as JsonObject).status==='approved';
                assertConflict(!approving || (!routing.awaiting && (!routing.has_enforced_evidence || routing.ready)),
                    'case_detection_pending','该审核轮次仍需补充检测。');
            }
            const {rows:[order]}=await client.query(`SELECT id,operation FROM business_archive.work_orders
                WHERE domain=$1 AND case_id=$2 AND attempt_id=$3`,[item.domain,item.case_id,item.attempt_id]);
            const [active] = await orm.select().from(d).where(and(eq(d.domain,item.domain),eq(d.case_id,item.case_id),
                eq(d.attempt_id,item.attempt_id),inArray(d.state,['sending','unknown'])));
            if(active) {
                assertConflict(active.actor_id===command.actor.id && active.request_key===command.key,
                    'case_decision_pending','该申请的审批结果尚未确认。');
                assertConflict(active.fingerprint===command.fingerprint,'idempotency_conflict','相同请求ID用于不同操作。');
                return {...active,id:active.id.toString()};
            }
            // The original request may still be in flight at cutover. Only its owner
            // and exact fingerprint can resume it. New decisions must use the order.
            assertConflict(!order || (order.id===command.workflowOrderId && order.operation===command.operation),
                'workflow_decision_required','该案卷已进入审核工单，请由获分配的审核人处理。');
            const [decision] = await orm.insert(d).values({domain:item.domain,case_id:item.case_id,attempt_id:item.attempt_id,
                actor_id:command.actor.id,actor_role:command.actor.role,tenant_scope:command.actor.tenant_id,request_key:command.key,
                method:command.method,path:command.path,instruction:command.body,fingerprint:command.fingerprint,operation:command.operation,state:'sending'})
                .returning({id:d.id,attempt_id:d.attempt_id,state:d.state});
            return {...decision,id:decision.id.toString()};
        });
    }
    async finish(id:string,state:'applied'|'refused'|'unknown',result:unknown) {
        await withOrm(this.db,orm=>orm.update(d).set({state,result,updated_at:sql`clock_timestamp()`})
            .where(and(eq(d.id,BigInt(id)),inArray(d.state,state==='applied'?['unknown','sending','applied']:['unknown','sending']))));
    }
    async refuseConflictingReplay(command:CaseCommand) {
        await withOrm(this.db,orm=>orm.update(d).set({state:'refused',updated_at:sql`clock_timestamp()`})
            .where(and(eq(d.actor_id,command.actor.id),eq(d.request_key,command.key),eq(d.fingerprint,command.fingerprint),
                inArray(d.state,['sending','unknown']))));
    }
    async confirmReplay(command:CaseCommand,result:unknown) {
        await withOrm(this.db,orm=>orm.update(d).set({state:'applied',result,updated_at:sql`clock_timestamp()`})
            .where(and(eq(d.actor_id,command.actor.id),eq(d.request_key,command.key),eq(d.fingerprint,command.fingerprint),
                inArray(d.state,['unknown','sending','applied']))));
    }
}
