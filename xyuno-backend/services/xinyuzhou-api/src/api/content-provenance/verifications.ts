import type {ContentVerifications} from '../../business/content-provenance/verifications.js';
import type {AdminRequest} from '../router.js';
import {legacyAsync} from '../failures.js';
import {BusinessError} from '../errors.js';
export function contentVerificationsAdmin(service:ContentVerifications,input:AdminRequest){return legacyAsync(async()=>{
 const path=input.path.replace(/^\/admin\/v1\/product\/content-provenance/,'').replace(/\/$/,'');
 if(path==='/inspect'&&input.method==='POST')return service.inspect(input.actor,input.body);
 if(path==='/verifications'&&input.method==='GET')return service.list(input.actor,Object.fromEntries(input.url.searchParams));
 const detail=/^\/verifications\/(verify_[a-f0-9-]{36})$/.exec(path);if(detail&&input.method==='GET')return service.detail(input.actor,detail[1]);
 throw new BusinessError(404,'not_found','核验管理接口不存在。');
 });}
