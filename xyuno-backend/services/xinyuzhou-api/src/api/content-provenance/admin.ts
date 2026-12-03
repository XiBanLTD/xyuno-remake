import type {ContentProvenance} from '../../business/content-provenance/service.js';
import type {LegacyAdminRequest} from '../product/operations-admin.js';
import {BusinessError} from '../errors.js';
export const contentProvenancePath=/^\/admin\/v1\/product\/content-provenance(?:\/|$)/;
export async function contentProvenanceAdmin(service:ContentProvenance,input:LegacyAdminRequest){
 const path=input.path.replace(contentProvenancePath,'/').replace(/\/$/,'');
 if(path==='/filing-settings'&&input.method==='GET')return service.filingSettings(input.actor);
 if(path==='/filing-settings'&&input.method==='PUT')return service.saveFilingSetting(input.actor,input.body);
 if(path==='/settings'&&input.method==='GET')return service.settings(input.actor);
 if(path==='/records'&&input.method==='GET')return service.list(input.actor,Object.fromEntries(input.url?.searchParams??[]));
 if(path==='/inspect'&&input.method==='POST')return service.inspect(input.actor,input.body);
 const record=/^\/records\/((?:aigc|history)_[a-f0-9]{64}|asset_[a-f0-9-]{36})(\/(?:artifact|original|attachment))?$/.exec(path);
 if(record&&input.method==='GET')return record[2]==='/attachment'?service.attachment(input.actor,record[1]):record[2]==='/original'?service.original(input.actor,record[1]):record[2]?service.artifact(input.actor,record[1]):service.detail(input.actor,record[1]);
 throw new BusinessError(404,'not_found','生成溯源接口不存在。');
}
