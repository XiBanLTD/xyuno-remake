import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { BusinessError,requireValue } from '../rules.js';
import type { PromptRepository } from '../ports/prompts.js';
import type { ModelCallerRepository,ModelCaller } from '../ports/model-callers.js';
import type { ModelConnectionRepository } from '../ports/prompt-delivery.js';
import { renderVersionFile } from './service.js';
type Actor={id:string;role:string};
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const root=(actor:Actor)=>requireValue(actor.role==='superadmin','permission_denied','仅平台超级管理员可管理 Model 调用方。','forbidden');
const publicCaller=({token_hash,...row}:ModelCaller)=>({...row,has_credential:!!token_hash});
function object(input:unknown,keys:string[],required=keys){requireValue(!!input&&typeof input==='object'&&!Array.isArray(input),'invalid_input','请求必须是对象。');const body=input as Record<string,unknown>;requireValue(Object.keys(body).every(key=>keys.includes(key))&&required.every(key=>Object.hasOwn(body,key)),'invalid_fields','请求字段不正确。');return body;}
function operation(value:unknown){requireValue(typeof value==='string'&&/^[A-Za-z0-9_-]{8,100}$/.test(value),'invalid_operation','操作编号须为 8–100 位字母、数字、下划线或短横线。');return value as string;}
function canonical(value:unknown):string{if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}';return JSON.stringify(value);}
export class ModelCallerService {
    constructor(private readonly prompts:PromptRepository,private readonly callers:ModelCallerRepository,private readonly legacy:ModelConnectionRepository,private readonly now=()=>new Date().toISOString()){}
    async read(actor:Actor,path:string[]){
        root(actor);
        if(!path.length){const items=await this.callers.transaction(async store=>(await store.list()).map(publicCaller),true);const legacy_items=await this.legacy.transaction(async store=>(await store.connections()).map(({credential,...row})=>({...row,has_credential:!!credential,legacy:true})),true);return {items,legacy_items};}
        if(path.length===1&&path[0]==='prompts')return this.prompts.transaction(async store=>({items:(await store.all()).filter(row=>row.owner_id===null&&!row.archived&&row.versions.length).map(row=>({id:row.id,name:row.name,versions:row.versions.map(version=>version.version)}))}),true);
        if(path.length===2&&path[0]==='requests')return this.callers.transaction(async store=>{const saved=await store.operation(actor.id,operation(path[1]));requireValue(!!saved,'not_found','未找到原调用方配置操作。','missing');return saved.result;},true);
        requireValue(path.length===1,'not_found','调用方接口不存在。','missing');return this.callers.transaction(async store=>{const caller=await store.get(path[0]!);requireValue(!!caller,'not_found','Model 调用方不存在。','missing');return publicCaller(caller);},true);
    }
    async write(actor:Actor,path:string[],input:unknown){
        root(actor);const creating=!path.length,rotating=path.length===2&&path[1]==='rotate';
        requireValue(creating||path.length===1||rotating,'not_found','调用方接口不存在。','missing');
        const body=rotating?object(input,['operation_id','revision']):object(input,['operation_id','revision','name','prompt_ids','enabled'],creating?['operation_id','name','prompt_ids']:['operation_id','revision','name','prompt_ids','enabled']);
        const key=operation(body.operation_id),fingerprint=digest(canonical({path,body}));
        let prompt_ids:string[]|undefined,name:string|undefined;
        if(!rotating){
            requireValue(typeof body.name==='string'&&!!body.name.trim()&&body.name.length<=100,'invalid_name','调用方名称须为 1–100 字符。');name=(body.name as string).trim();
            requireValue(Array.isArray(body.prompt_ids)&&body.prompt_ids.length<=200&&body.prompt_ids.every(id=>typeof id==='string'&&!!id&&id.length<=100),'invalid_scope','授权 Prompt 必须为至多 200 项编号数组。');
            prompt_ids=[...new Set(body.prompt_ids as string[])];
            requireValue(body.enabled===undefined||typeof body.enabled==='boolean','invalid_enabled','启用状态必须是布尔值。');
        }
        // Inspect successful operation before checking mutable Prompt availability on a replay.
        const previous=await this.callers.transaction(store=>store.operation(actor.id,key),true);
        if(previous){requireValue(previous.fingerprint===fingerprint,'IDEMPOTENCY_CONFLICT','同一操作编号不能用于不同配置。','conflict');return previous.result;}
        if(prompt_ids)await this.prompts.transaction(async store=>{for(const id of prompt_ids!){const row=await store.get(id);requireValue(!!row&&row.owner_id===null&&(!row.archived||body.enabled===false)&&row.versions.length>0,'invalid_scope','只能授权平台未归档且已发布的 Prompt。');}},true);
        return this.callers.transaction(async store=>{
            const previous=await store.operation(actor.id,key);if(previous){requireValue(previous.fingerprint===fingerprint,'IDEMPOTENCY_CONFLICT','同一操作编号不能用于不同配置。','conflict');return previous.result;}
            const old=creating?undefined:await store.get(path[0]!);
            if(!creating){requireValue(!!old,'not_found','调用方不存在。','missing');requireValue(body.revision===old.revision,'REVISION_CONFLICT','调用方配置已变化，请刷新核对。','conflict');}
            const token=creating||rotating?'mpc_'+randomBytes(32).toString('base64url'):undefined;
            const caller:ModelCaller={id:old?.id??randomUUID(),name:name??old!.name,prompt_ids:prompt_ids??old!.prompt_ids,enabled:rotating?old!.enabled:(body.enabled as boolean|undefined)??true,revision:(old?.revision??0)+1,token_hash:token?digest(token):old!.token_hash,updated_at:this.now()};
            await store.save(caller);const result=publicCaller(caller);await store.saveOperation(actor.id,key,{fingerprint,result});return {...result,...(token?{token}:{})};
        });
    }
    private async authorized(token:unknown,id:string){
        requireValue(typeof token==='string'&&/^mpc_[A-Za-z0-9_-]{43}$/.test(token),'invalid_caller_credential','需要有效的 Model 调用方 Bearer 凭据。','unauthorized');
        const caller=await this.callers.transaction(store=>store.token(digest(token as string)),true);
        requireValue(!!caller&&caller.enabled,'invalid_caller_credential','Model 调用方凭据无效或已停用。','unauthorized');
        requireValue(caller.prompt_ids.includes(id),'prompt_not_found','该 Prompt 或版本不可访问。','missing');return caller;
    }
    async fetch(token:unknown,id:string,version:string,format:unknown){
        await this.authorized(token,id);
        requireValue(/^\d+$/.test(version)&&Number.isSafeInteger(Number(version))&&Number(version)>0,'invalid_version','版本须为已发布的正整数。');
        requireValue(format==='markdown'||format==='xml','invalid_format','format 仅支持 markdown 或 xml。');
        const result=await this.prompts.transaction(async store=>{
            const row=await store.get(id);requireValue(!!row&&row.owner_id===null&&!row.archived,'prompt_not_found','该 Prompt 或版本不可访问。','missing');
            const published=row.versions.find(value=>value.version===Number(version));requireValue(!!published,'prompt_not_found','该 Prompt 或版本不可访问。','missing');
            const file=renderVersionFile(row.id,published,{format:format as 'markdown'|'xml',mode:'template'});
            return {prompt_id:row.id,prompt_name:published.name,version:published.version,published_at:published.published_at,renderer_version:published.renderer_version,checksum:published.checksum,definition:published.content,configuration:JSON.parse(published.content.configText),file:{format,mode:'template' as const,filename:file.filename,content_type:file.content_type,checksum:digest(file.result.text),content:file.result.text}};
        },true);
        // Configuration revocation during rendering must take effect before returning private Prompt content.
        await this.authorized(token,id);return result;
    }
}
