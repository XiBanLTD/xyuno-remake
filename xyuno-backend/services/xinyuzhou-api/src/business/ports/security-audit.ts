import type {AuditDimensionId} from '../../shared/security-audit-results.js';
export type AuditDimension='all'|AuditDimensionId;
export type AuditScenario='all'|'input'|'output'|'card';
export interface AuditSchedule { schedule_mode?:'interval'|'daily'; daily_time?:string }
export type AuditSettingsChange=AuditSchedule & {revision:number;enabled:boolean;start_at:string;interval_minutes:number};
export interface AuditState {
 schedule_mode:'interval'|'daily'; daily_time:string;
 revision:number; enabled:boolean; start_at:string; interval_minutes:number; watermark:string|null;
 window_start:string|null; window_end:string|null; window_target_end:string|null; next_page:number; status:string; last_error:string|null; last_success_at:string|null; next_run_at:string;
}
export interface AuditRecord {
 id:string; detection_request_id:string; service_code:string; bailian_request_id:string|null; data_id:string|null;
 provider_account_id:string|null; request_time:string; risk_level:string|null; labels:string|null; suggestion:string|null;
 content:string|null; scan_result:string|null; raw:Record<string,unknown>;
 account_id:string|null; tenant_id:string|null; card_id:string|null; conversation_id:string|null; link_evidence:Record<string,unknown>|null;
}
export interface AuditScope {tenant_id?:string; superadmin:boolean; include_risk_profile?:boolean}
export interface AuditFilter {kind:string;q:string;risk_level:string;linked:string;page:number;page_size:number}
export interface AuditLease {id:string;state:AuditState;start:string;end:string;page:number}
export interface AuditStore {
 recordAccess?(actor:string,tenant:string|null,kind:string,target:string|null,rowCount:number):Promise<void>;
 dashboardRecords(scope:AuditScope,period:AuditPeriod,filter:AuditDashboardRecordFilter,limit?:number):Promise<AuditDashboardRecords>;
 read():Promise<AuditState>;
 statistics(period?:AuditPeriod,scope?:AuditScope):Promise<AuditDatasetStatistics>;
 change(input:AuditSettingsChange,actor:string):Promise<AuditState|undefined>;
 claim(manual:boolean):Promise<AuditLease|null>;
 shrink(lease:AuditLease,end:string):Promise<void>;
 finish(lease:AuditLease,items:AuditRecord[],last:boolean):Promise<void>;
 fail(lease:AuditLease,code:string):Promise<void>;
 list(scope:AuditScope,filter:AuditFilter):Promise<{items:AuditRecord[];total:number;page:number;page_size:number}>;
 detail(scope:AuditScope,id:string):Promise<AuditRecord|undefined>;
 dashboard(scope:AuditScope,period:AuditPeriod,dimension?:AuditDimension,scenario?:AuditScenario,filter?:AuditDashboardFilter):Promise<AuditDashboard>;
 exportRecords(scope:AuditScope,filter:AuditFilter,limit:number):Promise<{items:AuditRecordExport[];total:number}>;
 exportUsers(scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter,limit:number):Promise<{items:AuditUserExport[];total:number}>;
 users(scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter):Promise<AuditUsers>;
 user(scope:AuditScope,period:AuditPeriod,accountId:string,tenantId:string):Promise<AuditUserDetail|undefined>;
}
export interface ScanPage {items:Record<string,unknown>[];total:number;query_request_id:string|null;provider_identity?:{provider:string;region:string}}
export interface ScanReader {configured():boolean;read(input:{start:string;end:string;page:number;page_size:number}):Promise<ScanPage>}

export interface AuditLink {bailian_request_id:string;account_id:string;tenant_id:string;card_id:string|null;conversation_id:string|null;evidence:Record<string,unknown>}
export type AuditLinkReader=(ids:string[])=>Promise<AuditLink[]>;

export interface AuditPeriod {days:number;time_zone:'Asia/Shanghai';start_at:string;end_at:string;grain:'day';counting_unit:'scan_record'}
export interface AuditDashboard {
 technical_failed_count?:number;technical_unknown_count?:number;technical_confirmed_count?:number;unique_user_count?:number;
 risk_categories?:{id:string;name:string;count:number;by_risk:Record<string,number>}[];categorized_risk_count?:number;uncategorized_risk_count?:number;multi_category_count?:number;
 total:number; risk_count:number; linked_count:number; unlinked_count:number;
 by_service:{name:string;count:number;risk_count:number}[];by_risk:{name:string;count:number}[];
 trend:{date:string;total:number|null;risk_count:number|null;observed:boolean;complete:boolean}[];top_labels:{label:string;count:number}[];
 dimensions:{id:string;name:string;total:number|null;risk_count:number|null}[];
 stages:{id:string;name:string;total:number|null;risk_count:number|null;available:boolean}[];
 observed_start:string|null;observed_end:string|null;with_content_count:number;missing_content_count:number;invalid_scan_result_count:number;
 association:{linked_count:number;unlinked_count:number;card_context_count:number;conversation_count:number;card_content_count:number};
 /** In-scope records the dashboard index did not cover and that were merged in memory (a lower bound once the store fell back to the legacy path). */
 unprojected_count?:number;
}

export interface AuditUserFilter {page:number;page_size:number;q:string;risk:'all'|'risk'|'realtime'}
export interface AuditUserStats {realtime_hit_count?:number;
 account_id:string;tenant_id:string;record_count:number;risk_count:number;risk_rate:number|null;
 cloud_record_count:number;publication_review_count:number;publication_rejected_count:number;
 active_days:number;last_detected_at:string;input_count:number;output_count:number;unknown_count:number;
 top_labels:{label:string;count:number}[];
}
export interface AuditUserTrend {date:string;total:number|null;risk_count:number|null;active_users:number|null;observed:boolean;complete:boolean}
export interface AuditUserActivity {trend:AuditUserTrend[];stages:{id:string;name:string;total:number;risk_count:number}[]}
export interface AuditSummaryPoint {date:string;record_count:number|null;linked_count:number|null;unlinked_count:number|null;participant_count:number|null;observed:boolean;complete:boolean}
export interface AuditMetricComparison {current:number|null;previous:number|null;delta:number|null;ratio:number|null;state:'up'|'down'|'same'|'new'|'unavailable'}
export interface AuditSummaryComparison {period:{current_start:string;current_end:string;previous_start:string;previous_end:string;time_zone:'Asia/Shanghai'};record_count:AuditMetricComparison;linked_count:AuditMetricComparison;unlinked_count:AuditMetricComparison;participant_count:AuditMetricComparison}
export interface AuditUsers extends AuditUserActivity {
 publication_status:{status:string;count:number}[];
 cloud_stages:AuditUserActivity['stages'];
 overall_trend:AuditUserTrend[];
 unlinked_recent?:Pick<AuditRecord,'id'|'request_time'|'service_code'|'risk_level'|'detection_request_id'>[];
 summary_trend:AuditSummaryPoint[];summary_comparison:AuditSummaryComparison;
 items:AuditUserStats[];total:number;page:number;page_size:number;
 summary:{record_count:number;linked_count:number;unlinked_count:number;participant_count:number;linked_risk_count:number;risk_rate:number|null;cloud_record_count:number;linked_cloud_record_count:number;publication_review_count:number;publication_rejected_count:number};
}
export interface AuditRecentRecord {id:string;request_time:string;service_code:string;risk_level:string|null;input_summary:string|null;conversation_id:string|null}
export interface AuditRiskReviewSummary {id:string;audit_record_id:string;direction:string;state:string;input_attribution:string;counts_as_user_violation:boolean;request_time:string;decided_at:string|null}
export interface AuditRiskProfile {ai_hits:number;pending:number;dismissed:number;confirmed_user_violations:number;repeat_confirmations:number;model_output_confirmed:number;recent_reviews:AuditRiskReviewSummary[];latest_user_violation:AuditRiskReviewSummary|null}
export interface AuditUserDetail extends AuditUserActivity {risk_profile?:AuditRiskProfile;recent_records:AuditRecentRecord[];user:AuditUserStats;by_risk:{name:string;count:number}[];top_labels:{label:string;count:number}[]}

export type AuditRecordExport=Pick<AuditRecord,'id'|'request_time'|'service_code'|'risk_level'|'labels'|'suggestion'|'account_id'|'tenant_id'|'card_id'|'conversation_id'>;
export type AuditUserExport=Omit<AuditUserStats,'top_labels'>;

export interface AuditDatasetStatistics {
 total:number; historical_count:number; synthetic_count:number; other_count:number;
 observed_start:string|null; observed_end:string|null;
 daily:{date:string;historical_count:number;synthetic_count:number;other_count:number}[];
 sync_trend:{bucket_start:string;synced_count:number}[];
}

export interface AuditDashboardFilter {tenant_id?:string;audit_source?:'all'|'realtime'|'cloud'|'card';model_id?:string;model_version?:string;policy_ref?:string;policy_version?:string}
export interface AuditDashboardRecordFilter extends AuditDashboardFilter {risk_category?:string;dimension:AuditDimension;scenario:AuditScenario;metric:'total'|'risk';page:number;page_size:number}
/** unprojected_count is the number of in-scope records the dashboard index did not cover (a lower bound once the store fell back to the legacy path). total_capped and has_next appear only when the total cap is enabled. */
export interface AuditDashboardRecords {items:AuditDashboardRecord[];total:number;page:number;page_size:number;unprojected_count?:number;total_capped?:boolean;has_next?:boolean}
export type AuditDashboardRecord=Pick<AuditRecord,'id'|'request_time'|'service_code'|'risk_level'|'tenant_id'|'account_id'> & {audit_source:string|null;model_id:string|null;model_version:string|null;policy_ref:string|null;policy_version:string|null;review_state:string|null;risk_review_id:string|null};
