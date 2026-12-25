import type {AuditRecord} from '../../business/ports/security-audit.js';
import {auditRequestStage,auditResultEvidence} from '../../shared/security-audit-results.js';
import {dashboardCategories,dashboardLabels,dashboardRisk,dashboardSource,dashboardStage,dashboardTechnicalState,dashboardWorkDetection} from './dashboard-filter.js';
/** Bump when any column below changes meaning; the projector recomputes rows stored with an older version. */
export const PROJECTOR_VERSION=1;
/** Bump when the structure or meaning of the hourly pre-aggregation (migration 0045) changes; the Rollup_Builder rebuilds hours stored with an older version. */
export const ROLLUP_VERSION=1;
/** Bump when the user audit pre-aggregation (migration 0049, user-rollup-build.ts) changes structure or meaning; only the user part of the built hours is rebuilt. */
export const USER_ROLLUP_VERSION=1;
/** Row of business_archive.security_audit_dashboard_index (migration 0039); column names match the DDL. */
export interface DashboardIndexRow{
 record_id:string;revision:string;projector_version:number;
 request_time:string;tenant_id:string|null;account_id:string|null;
 visible:boolean;r4:boolean;risk_level:string|null;
 source:'card'|'realtime'|'cloud';manual:boolean;work:boolean;status_detected:boolean;
 stage:'input'|'output'|'unknown'|null;
 modality:string|null;model_id:string|null;model_version:string|null;policy_ref:string|null;policy_version:string|null;
 match_model_id:string;match_model_version:string;match_policy_ref:string;match_policy_version:string;
 service_code:string;
 risk:boolean;technical:'confirmed'|'failed'|'unknown';
 dims_present:string[];dims_risk:string[];
 labels:string[];categories:string[];
 dim_labels:Record<string,string[]>;dim_categories:Record<string,string[]>;
 invalid_scan_result:boolean;
 linked:boolean;card_context:boolean;conversation:boolean;with_content:boolean;
}
/** A security_audit_records row with the columns the projection reads that AuditRecord does not carry. */
export type DashboardIndexSource=AuditRecord&{dashboard_revision:string;reconciled_to:string|null};
// Same text the legacy loop shows: strings and numbers only, anything else is absent.
const metadata=(raw:Record<string,unknown>,key:string)=>typeof raw[key]==='string'?raw[key] as string:typeof raw[key]==='number'?String(raw[key]):null;
// Same text the legacy filter compares (dashboardMatches): String(raw[k]??'').
const matchText=(raw:Record<string,unknown>,key:string)=>String(raw[key]??'');
// Same as the legacy WHERE: detectionVisibility plus COALESCE(raw->>'excluded_test_data','false')<>'true'.
const isVisible=(row:DashboardIndexSource)=>row.reconciled_to===null
 &&row.raw.source!=='case_moderation_routing'&&row.raw.source!=='frozen_work_coverage'
 &&row.raw.excluded_test_data!==true&&row.raw.excluded_test_data!=='true';
/**
 * Computes every dashboard index column with the legacy judgement functions, so SQL over the index agrees with
 * matchesDashboardRecord and DashboardAccumulator.add. Pure: reads the row only. Array and object key order follows the
 * evidence maps, which are filled in a fixed order by auditResultEvidence.
 */
export function projectAuditRecord(row:DashboardIndexSource):DashboardIndexRow{
 const manual=row.service_code==='card_publication_review';
 const work=dashboardWorkDetection(row);
 const source=dashboardSource(row);
 const evidence=auditResultEvidence(row);
 const labels=dashboardLabels(row,evidence.labels);
 const dimensions=[...evidence.dimensions].filter(([,risk])=>risk!==undefined);
 return {
  record_id:row.id,revision:row.dashboard_revision,projector_version:PROJECTOR_VERSION,
  request_time:row.request_time,tenant_id:row.tenant_id,account_id:row.account_id,
  visible:isVisible(row),r4:row.risk_level==='R4',risk_level:row.risk_level,
  source,manual,work,status_detected:row.raw.status==='detected',
  stage:source==='card'?null:dashboardStage(row)??auditRequestStage(row.service_code),
  modality:metadata(row.raw,'modality'),
  model_id:metadata(row.raw,'model_id'),model_version:metadata(row.raw,'model_version'),
  policy_ref:metadata(row.raw,'policy_ref'),policy_version:metadata(row.raw,'policy_version'),
  match_model_id:matchText(row.raw,'model_id'),match_model_version:matchText(row.raw,'model_version'),
  match_policy_ref:matchText(row.raw,'policy_ref'),match_policy_version:matchText(row.raw,'policy_version'),
  service_code:row.service_code,
  risk:dashboardRisk(row),technical:dashboardTechnicalState(row),
  dims_present:dimensions.map(([id])=>id),dims_risk:dimensions.filter(([,risk])=>risk===true).map(([id])=>id),
  labels,categories:dashboardCategories(labels),
  dim_labels:Object.fromEntries([...evidence.dimension_labels].map(([id,values])=>[id,[...values]])),
  dim_categories:Object.fromEntries([...evidence.dimension_labels].map(([id,values])=>[id,dashboardCategories([...values])])),
  invalid_scan_result:evidence.invalid_scan_result,
  // Truthiness, as the legacy accumulator tests these values (an empty string counts as absent).
  linked:Boolean(row.account_id),card_context:Boolean(row.card_id),conversation:Boolean(row.conversation_id),with_content:Boolean(row.content),
 };
}
