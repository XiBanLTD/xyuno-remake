import type {AccountHistory} from '../../business/ingest/account-history.js';
import type {AdminRequest} from '../router.js';
import {BusinessError} from '../errors.js';
import {legacyAsync} from '../failures.js';
import {decodePathSegment} from '../path-segment.js';
export const accountHistoryPath=/^\/admin\/v1\/product\/accounts\/([^/]+)\/history\/?$/;
export function accountHistoryAdmin(service:AccountHistory,input:AdminRequest){
 if(input.method!=='GET')throw new BusinessError(405,'method_not_allowed','该入口仅支持查询。',{allow:['GET']});
 return legacyAsync(()=>service.list(input.actor,decodePathSegment(accountHistoryPath.exec(input.path)![1],'invalid_account','账号标识无效。'),{limit:input.url.searchParams.get('limit'),cursor:input.url.searchParams.get('cursor')}));
}
