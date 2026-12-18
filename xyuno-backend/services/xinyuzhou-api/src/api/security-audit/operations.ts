import type { ModerationOperations } from "../../business/security-audit/operations.js";
import type { AdminRequest } from "../router.js";
import { legacyAsync } from "../failures.js";
import { BusinessError } from "../errors.js";

export const moderationOperationsPath = /^\/admin\/v1\/product\/security-audit\/(alerts|alert-notices|alert-subscription|review-quality)(?:\/|$)/;
export function moderationOperationsAdmin(service:ModerationOperations,input:AdminRequest) {
  return legacyAsync(async()=>{
    const path=input.path.replace(/^\/admin\/v1\/product\/security-audit/,"").replace(/\/$/,"");
    const query=input.url.searchParams, tenant_id=query.get("tenant_id")||undefined;
    if(path==="/alerts"&&input.method==="GET") return service.alerts(input.actor,{
      tenant_id,page:query.get("page")??undefined,page_size:query.get("page_size")??undefined,status:query.get("status")??undefined,
    });
    if(path==="/alert-subscription"&&input.method==="GET") return service.subscription(input.actor);
    if(path==="/alert-subscription"&&input.method==="POST") return service.saveSubscription(input.actor,input.body);
    if(path==="/alert-notices"&&input.method==="GET") return service.alertNotices(input.actor,{limit:query.get("limit")??undefined});
    if(path==="/alert-notices/read"&&input.method==="POST") return service.markAlertsSeen(input.actor,input.body);
    if(path==="/review-quality"&&input.method==="GET") return service.quality(input.actor,{
      tenant_id,start_date:query.get("start_date")??undefined,end_date:query.get("end_date")??undefined,
    });
    if(path==="/review-quality/spotchecks"&&input.method==="POST") return service.spotcheck(input.actor,input.body);
    const match=/^\/alerts\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/(claim|close))?$/.exec(path);
    if(match&&!match[2]&&input.method==="GET") return service.alert(input.actor,match[1]);
    if(match&&match[2]&&input.method==="POST") return service.changeAlert(input.actor,match[1],match[2] as "claim"|"close",input.body);
    throw new BusinessError(404,"not_found","安全审核运营接口不存在。");
  });
}
