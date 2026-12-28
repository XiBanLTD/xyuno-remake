import { alertKinds, alertLevels, defaultAlertSubscription, type AlertStatus, type ModerationOperationsStore } from "../ports/moderation-operations.js";
import { fields,requireValue,text } from "../rules.js";
import { auditDashboardPeriod } from "./service.js";
import { mayReviewSafetyRisk } from "./risk-reviews.js";

type Actor=Parameters<typeof mayReviewSafetyRisk>[0];
type AlertQuery={tenant_id?:string;page?:string;page_size?:string;status?:string};
type ReviewQuery={tenant_id?:string;start_date?:string;end_date?:string};
export class ModerationOperations {
  constructor(private readonly store:ModerationOperationsStore){}
  private scope(actor:Actor,desired?:string) {
    requireValue(mayReviewSafetyRisk(actor),"permission_denied","没有受限安全复核权限。","forbidden");
    const own=actor.role==="superadmin"?null:actor.tenant_id!;
    requireValue(!own||!desired||desired===own,"permission_denied","不能访问其他租户。","forbidden");
    return own??desired??null;
  }
  async subscription(actor:Actor) {
    this.scope(actor);
    const saved=await this.store.subscription(actor.id);
    return {kinds:(saved??defaultAlertSubscription).kinds,levels:(saved??defaultAlertSubscription).levels,defaulted:!saved};
  }
  async saveSubscription(actor:Actor,body:unknown) {
    this.scope(actor);
    fields(body,["kinds","levels"]);
    const pick=(value:unknown,allowed:readonly string[],name:string)=>{
      requireValue(Array.isArray(value)&&value.length<=allowed.length&&value.every(item=>allowed.includes(item)),"invalid_subscription",name+"无效。");
      return [...new Set(value as string[])].sort();
    };
    await this.store.saveSubscription(actor.id,pick(body.kinds,alertKinds,"告警类别"),pick(body.levels,alertLevels,"告警等级"));
    return this.subscription(actor);
  }
  /** In-app alert messages for the operator's own subscription within their tenant scope; nothing is sent externally. */
  async alertNotices(actor:Actor,q:{limit?:string}) {
    const tenant=this.scope(actor),limit=Number(q.limit??20);
    requireValue(Number.isInteger(limit)&&limit>=1&&limit<=100,"invalid_query","条数须为 1 至 100。");
    const subscription=await this.store.subscription(actor.id)??defaultAlertSubscription;
    return this.store.alertNotices(tenant,subscription,limit);
  }
  async markAlertsSeen(actor:Actor,body:unknown) {
    this.scope(actor);
    fields(body,["before"]);
    // Accepts the alert's own last_at text so the boundary keeps database precision.
    requireValue(typeof body.before==="string"&&/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d(:?\d\d)?)$/.test(body.before),"invalid_field","before 须为有效时间。");
    await this.store.markAlertsSeen(actor.id,body.before,defaultAlertSubscription);
    return {ok:true};
  }
  async alerts(actor:Actor,q:AlertQuery) {
    const tenant=this.scope(actor,q.tenant_id),page=Number(q.page??1),page_size=Number(q.page_size??25),status=q.status;
    requireValue(Number.isInteger(page)&&page>=1&&page<=100000&&Number.isInteger(page_size)&&page_size>=1&&page_size<=100&&
      (!status||["open","claimed","closed"].includes(status)),"invalid_query","告警筛选无效。");
    const rows=await this.store.alerts(tenant,status ? status as AlertStatus : null,page_size+1,(page-1)*page_size);
    return {items:rows.slice(0,page_size),page,page_size,has_more:rows.length>page_size};
  }
  async alert(actor:Actor,id:string) {
    const row=await this.store.alert(id,this.scope(actor));
    requireValue(row,"alert_not_found","告警不存在。","missing");
    return row;
  }
  async changeAlert(actor:Actor,id:string,action:"claim"|"close",body:unknown) {
    const tenant=this.scope(actor);
    fields(body,action==="claim"?["revision"]:["revision","reason"]);
    requireValue(Number.isSafeInteger(body.revision)&&Number(body.revision)>=0,"revision_required","缺少有效版本。");
    const reason=action==="close"?text(body.reason,"reason",1000,true).trim():null;
    const row=await this.store.changeAlert(id,tenant,Number(body.revision),actor.id,action,reason);
    requireValue(row,"alert_state_conflict","告警不存在、已变更或当前不可操作。","conflict");
    return row;
  }
  async quality(actor:Actor,q:ReviewQuery) {
    const tenant=this.scope(actor,q.tenant_id);
    const period=auditDashboardPeriod(new Date(),q.start_date,q.end_date);
    const [queues,samples]=await Promise.all([this.store.quality(tenant,period),this.store.samples(tenant,period)]);
    return {queues,period,sample_scope:{...samples,population:"公开作品人工抽检中有记录的样本",
      missing_findings_rate:samples.sampled?samples.found/samples.sampled:null}};
  }
  async spotcheck(actor:Actor,body:unknown) {
    const tenant=this.scope(actor);
    fields(body,["case_id","attempt_id","conclusion"]);
    const id=text(body.case_id,"case_id",512,true),attempt=text(body.attempt_id,"attempt_id",512,true);
    requireValue(body.conclusion==="cleared"||body.conclusion==="confirmed","invalid_conclusion","抽检结论无效。");
    requireValue(await this.store.spotcheck(tenant,actor.id,id,attempt,body.conclusion),
      "sample_not_eligible","抽检仅适用于可访问且已公开的低风险作品轮次。","missing");
    return {recorded:true};
  }
}
