import { createHash,randomUUID } from 'node:crypto';
import { BusinessError,requireValue } from '../rules.js';
import { renderOptions,renderVersionFile } from './service.js';
import type { PromptRepository,PromptRequestContext } from '../ports/prompts.js';
import type { ModelConnectionRepository,ModelConnection,DeliveryCredential,PromptDeliveryTransport,PromptDelivery,PromptEnvelope } from '../ports/prompt-delivery.js';
type Actor={id:string;role:string;name?:string};
const fail=(code:string,message:string,kind:'invalid'|'conflict'|'missing'|'forbidden'|'unavailable'='invalid'):never=>{throw new BusinessError(kind,code,message);};
function root(actor:Actor){requireValue(actor.role==='superadmin','permission_denied','仅平台超级管理员可配置 Model 服务和发送提示词。','forbidden');}
function object(input:unknown,allowed:string[],required:string[]){requireValue(!!input&&typeof input==='object'&&!Array.isArray(input),'invalid_input','请求必须是对象。');const body=input as Record<string,unknown>;requireValue(Object.keys(body).every(key=>allowed.includes(key))&&required.every(key=>Object.hasOwn(body,key)),'invalid_fields','请求字段不正确。');return body;}
function text(value:unknown,label:string,max:number){requireValue(typeof value==='string'&&!!value.trim()&&value.length<=max,'invalid_field',`${label}不能为空且最多 ${max} 字符。`);return (value as string).trim();}
function operation(value:unknown){const id=text(value,'操作编号',100);requireValue(/^[A-Za-z0-9_-]{8,100}$/.test(id),'invalid_operation','操作编号须为 8–100 位字母、数字、下划线或短横线。');return id;}
function endpoint(value:unknown){const raw=text(value,'接口地址',2000);let url:URL;try{url=new URL(raw);}catch{return fail('invalid_url','请填写完整的 HTTP 或 HTTPS 接口地址。');}requireValue(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.hash&&!url.search,'invalid_url','接口地址须为 HTTP(S)，不能包含凭据、查询参数或片段。');return url.href;}
function canonical(value:unknown):string{if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}';return JSON.stringify(value);}
const digest=(value:unknown)=>createHash('sha256').update(canonical(value)).digest('hex');
const publicConnection=({credential,...row}:ModelConnection)=>({...row,has_credential:!!credential});
export class PromptDeliveryService {
    constructor(private readonly prompts:PromptRepository,private readonly models:ModelConnectionRepository,private readonly transport:PromptDeliveryTransport,private readonly credential?:DeliveryCredential,private readonly now=()=>new Date().toISOString()){}
    async read(actor:Actor,path:string[]) {
        root(actor);
        if(path[0]==='model-connections')return this.models.transaction(async store=>{
            if(path.length===1)return {items:(await store.connections()).map(publicConnection)};
            if(path.length===3&&path[1]==='requests'){
                const creation=await store.creation(actor.id,operation(path[2]));
                if(!creation)return fail('not_found','未找到原创建请求。','missing');
                return publicConnection(creation.connection);
            }
            if(path.length!==2)return fail('not_found','接口不存在。','missing');
            const row=await store.connection(path[1]!);if(!row)return fail('not_found','Model 服务不存在。','missing');return publicConnection(row);
        },true);
        if(path[0]==='deliveries'&&path.length===2)return this.models.transaction(async store=>{
            const id=operation(path[1]),request=await store.request(id);
            if(!request||request.actor_id!==actor.id)return fail('not_found','原发送记录不存在。','missing');
            if(request.record.status==='pending'&&Date.parse(request.deadline_at)<=Date.parse(this.now())){
                request.record={...request.record,status:'unknown',error:'发送结果未确认，不能自动重复发送。请联系接收端核对操作编号和内容校验值。'};
                await store.finish(id,request.record);
            }
            return request.record;
        });
        return fail('not_found','接口不存在。','missing');
    }
    async write(actor:Actor,path:string[],input:unknown,context:PromptRequestContext) {
        root(actor);
        if(path[0]==='model-connections')return this.saveConnection(actor,path,input);
        if(path.length!==4||path[1]!=='versions'||path[3]!=='send')return fail('not_found','接口不存在。','missing');
        const body=object(input,['operation_id','destination_id','delivery','format','mode','values'],['operation_id','destination_id','delivery','format','mode']);
        const id=operation(body.operation_id),destination=text(body.destination_id,'Model 服务',100);
        requireValue(body.delivery==='json'||body.delivery==='file','invalid_delivery','请选择 JSON 或 Prompt 文件发送方式。');
        const delivery=body.delivery as 'json'|'file',options=renderOptions(body),fingerprint=digest({prompt_id:path[0],version:path[2],...body});
        // Replays inspect durable intent before reading mutable configuration or re-rendering.
        const previous=await this.models.transaction(store=>store.request(id),true);
        if(previous){requireValue(previous.actor_id===actor.id&&previous.fingerprint===fingerprint,'IDEMPOTENCY_CONFLICT','该操作编号已用于其他发送请求。','conflict');return this.read(actor,['deliveries',id]);}
        const file=await this.prompts.transaction(async store=>{
            const row=await store.get(path[0]!);
            requireValue(!!row&&row.owner_id===null,'prompt_not_found','平台提示词方案不存在。','missing');
            const version=row.versions.find(version=>String(version.version)===path[2]);
            requireValue(!!version,'version_not_found','已发布的提示词版本不存在。','missing');
            return {...renderVersionFile(row.id,version,options,'发送'),name:version.name,version:version.version};
        },true);
        const prepared=await this.models.transaction(async store=>{
            const existing=await store.request(id);
            if(existing){requireValue(existing.actor_id===actor.id&&existing.fingerprint===fingerprint,'IDEMPOTENCY_CONFLICT','该操作编号已用于其他发送请求。','conflict');return {existing:existing.record};}
            const connection=await store.connection(destination);
            requireValue(!!connection&&connection.enabled,'destination_unavailable','Model 服务不存在或已停用。','conflict');
            if(!this.credential)return fail('credential_unavailable','现有服务凭据加密设施尚未配置。','unavailable');
            const record:PromptDelivery={id,kind:'send',tenant_id:null,actor_id:actor.id,actor_name:actor.name||actor.id,created_at:this.now(),...context,prompt_id:path[0]!,prompt_name:file.name,version:file.version,format:options.format!,mode:options.mode!,filename:file.filename,content_type:file.content_type,content:file.result.text,checksum:createHash('sha256').update(file.result.text,'utf8').digest('hex'),status:'pending',error:null,target_server:{id:connection.id,name:connection.name,address:delivery==='json'?connection.json_url:connection.file_url},operation_id:id,verified_at:null,delivery};
            await store.saveRequest(id,{actor_id:actor.id,fingerprint,deadline_at:new Date(Date.parse(record.created_at)+connection.timeout_ms+5000).toISOString(),record});
            return {connection,record};
        });
        if('existing' in prepared)return prepared.existing;
        const {connection,record}=prepared;
        const envelope:PromptEnvelope={operation_id:id,prompt_id:record.prompt_id,prompt_name:record.prompt_name,version:record.version,format:record.format,mode:record.mode,filename:record.filename,content_type:record.content_type,checksum:record.checksum,content:record.content};
        const outcome=await this.transport.send({...connection,credential:this.credential!.open(connection.credential)},delivery,envelope);
        const completed:PromptDelivery={...record,...outcome,verified_at:outcome.status==='received'?this.now():null};
        await this.models.transaction(store=>store.finish(id,completed));
        return completed;
    }
    private async saveConnection(actor:Actor,path:string[],input:unknown){
        requireValue(path.length===1||path.length===2,'invalid_path','无效 Model 服务路径。');
        const creating=path.length===1;
        const body=object(input,['operation_id','revision','name','json_url','file_url','bearer_token','timeout_ms','enabled'],creating?['operation_id','name','json_url','file_url','bearer_token']:[ 'operation_id','revision','name','json_url','file_url','enabled']);
        const name=text(body.name,'服务名称',100),json_url=endpoint(body.json_url),file_url=endpoint(body.file_url),timeout_ms=body.timeout_ms??30000;
        requireValue(Number.isInteger(timeout_ms)&&Number(timeout_ms)>=1000&&Number(timeout_ms)<=120000,'invalid_timeout','超时须为 1000–120000 毫秒。');
        const enabled=body.enabled??true;requireValue(typeof enabled==='boolean','invalid_enabled','启用状态必须为布尔值。');
        if(!this.credential)return fail('credential_unavailable','现有服务凭据加密设施尚未配置。','unavailable');
        const key=operation(body.operation_id),fingerprint=digest({id:creating?null:path[1],...body});
        return this.models.transaction(async store=>{
            if(key){const previous=await store.creation(actor.id,key);if(previous){requireValue(previous.fingerprint===fingerprint,'IDEMPOTENCY_CONFLICT','该操作编号已用于其他创建内容。','conflict');return publicConnection(previous.connection);}}
            const old=creating?undefined:await store.connection(path[1]!);
            if(!creating){requireValue(!!old,'not_found','Model 服务不存在。','missing');requireValue(body.revision===old.revision,'REVISION_CONFLICT','Model 配置已更新，请刷新核对。','conflict');}
            let credential=old?.credential;
            if(body.bearer_token!==undefined){const token=text(body.bearer_token,'接收端 Bearer 凭据',4096);requireValue(!/[\r\n]/.test(token),'invalid_credential','Bearer 凭据不能包含换行。');credential=this.credential!.seal(token);}
            requireValue(!!credential,'credential_required','请填写接收端 Bearer 凭据。');
            const row:ModelConnection={id:old?.id??randomUUID(),name,json_url,file_url,credential,timeout_ms:Number(timeout_ms),enabled,revision:(old?.revision??0)+1,updated_at:this.now()};
            await store.saveConnection(row);if(key)await store.saveCreation(actor.id,key,{fingerprint,id:row.id,connection:row});return publicConnection(row);
        });
    }
}
