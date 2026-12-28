import { createHash, randomUUID } from 'node:crypto';
import { renderPrompt, validatePrompt, validatePromptStructure, rendererVersion, type PromptContent } from '@xinyuzhou/contracts/prompt-config';
type Principal = { id:string; role:string; tenant_id?:string|null; permissions?:unknown; capabilities?:unknown; name?:string };
import type { PromptRecord, PromptListRecord, PromptRepository, PromptSnapshot, PromptStore, PromptVersion, PromptFileRecord, PromptRequestContext } from '../ports/prompts.js';
import { BusinessError, requireValue } from '../rules.js';
class ManagementFailure extends BusinessError {
    constructor(kind:'invalid'|'forbidden'|'not_found'|'conflict'|'unprocessable',message:string,code?:string) { super(kind==='not_found'?'missing':kind,code??(kind==='forbidden'?'permission_denied':kind),message); }
}
function tenant(actor:Principal):string|null {
    if(actor.role==='superadmin') return null;
    requireValue(typeof actor.tenant_id==='string' && !!actor.tenant_id && (actor.role==='dealer'||actor.role==='admin'&&[actor.permissions,actor.capabilities].some(value=>Array.isArray(value)&&value.includes('product.prompt.manage'))),'permission_denied','当前运营身份无权管理提示词方案。','forbidden');
    return actor.tenant_id;
}
// Q13/D3: the code names the meaning instead of the kind: `invalid_request` for a body of the wrong shape, `invalid_field` for a value that is not acceptable.
const invalid=(message:string,code='invalid_field'):never=>{throw new ManagementFailure('invalid',message,code);};
function object(value:unknown,allowed:string[],required=allowed):Record<string,unknown> {
    if(!value || typeof value!=='object' || Array.isArray(value)) return invalid('请求必须是对象。','invalid_request');
    const result=value as Record<string,unknown>;
    if(Object.keys(result).some(key=>!allowed.includes(key)) || required.some(key=>!Object.hasOwn(result,key))) return invalid('请求字段不正确。','invalid_request');
    return result;
}
function text(value:unknown,max:number,label:string) {if(typeof value!=='string'||value.length>max) return invalid(`${label}必须是长度不超过 ${max} 的文本。`); return value;}
function integer(value:unknown,min:number,max:number) {if(typeof value!=='number'||!Number.isInteger(value)||value<min||value>max) return invalid('整数参数超出范围。');return value;}
// Q13/D3: a page or page size outside its range is invalid_pagination like every other list; `integer` keeps its other uses.
function pageParameter(value:unknown,max:number) {if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>max) throw new ManagementFailure('invalid','分页参数无效。','invalid_pagination');return value;}
function boolean(value:unknown) {if(typeof value!=='boolean') return invalid('开关字段必须是布尔值。');return value;}
function choice<T extends string>(value:unknown,values:readonly T[]):T {if(!values.includes(value as T)) return invalid('选项不正确。');return value as T;}
function jsonValue(value:unknown):boolean {return value===null||typeof value==='string'||typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value))||(Array.isArray(value)&&value.every(jsonValue))||(!!value&&typeof value==='object'&&Object.values(value).every(jsonValue));}
export function promptContent(value:unknown):PromptContent {
    const issues=validatePromptStructure(value);
    if(issues.length)return invalid(issues.map(issue=>`${issue.path}: ${issue.message}`).join('\n'));
    const content=value as PromptContent;
    for(const rows of [content.sections,content.variables]) {
        const ids=new Set<string>();
        for(const row of rows) {if(!row.id||ids.has(row.id))return invalid('稳定 ID 不能为空或重复。');ids.add(row.id);}
    }
    if(!jsonValue(content)||JSON.stringify(content).length>1000000)return invalid('方案内容必须是有效 JSON 且不超过 1000000 字符。');
    return structuredClone(content);
}

function metadata(body:Record<string,unknown>,actor:Principal,previousColors:Record<string,string>={}):Omit<PromptSnapshot,'content'> {
    const name=text(body.name,200,'方案名称');if(!name.trim()) return invalid('方案名称不能为空。');
    if(!Array.isArray(body.tags)||body.tags.length>20) return invalid('标签必须是数组且不超过 20 项。');
    const visibility=choice(body.visibility,['public','private'] as const);
    if(actor.role!=='superadmin'&&visibility!=='private') throw new ManagementFailure('forbidden','代理商自有方案必须保持私有。');
    const tags=body.tags.map(value=>{const label=text(value,100,'标签');if(!label.trim())return invalid('标签内容不能为空。');return label;});
    const colors=body.tag_colors===undefined?Object.fromEntries(Object.entries(previousColors).filter(([name])=>tags.includes(name))):object(body.tag_colors,tags,[]);
    const tag_colors=Object.fromEntries(Object.entries(colors).map(([name,color])=>{if(typeof color!=='string'||!/^#[0-9a-fA-F]{6}$/.test(color))return invalid('标签颜色必须为 #RRGGBB 格式。');return [name,color.toUpperCase()];}));
    return {name,purpose:text(body.purpose,2000,'用途'),tags,tag_colors,visibility};
}
function snapshot(row:PromptSnapshot):PromptSnapshot {return {name:row.name,purpose:row.purpose,tags:row.tags,...(row.tag_colors===undefined?{}:{tag_colors:row.tag_colors}),visibility:row.visibility,content:row.content};}
function editable(actor:Principal,row:Pick<PromptRecord,'owner_id'>) {return actor.role==='superadmin'?row.owner_id===null:row.owner_id===tenant(actor);}
function readable(actor:Principal,row:PromptRecord) {return editable(actor,row)||(row.owner_id===null&&row.versions.some(version=>version.visibility==='public'));}
function published<V extends {visibility:string}>(row:{versions:V[]}) {return row.versions.filter(version=>version.visibility==='public').at(-1);}
function projected(actor:Principal,row:PromptRecord|PromptListRecord,includeContent=true) {
    const canEdit=editable(actor,row),version=canEdit?undefined:published(row);
    const source=version??row;
    return {id:row.id,owner_id:row.owner_id,archived:row.archived,revision:canEdit?row.revision:source===row?0:(source as PromptVersion).revision,updated_at:canEdit?row.updated_at:version!.published_at,latest_version:canEdit?(row.versions.at(-1)?.version??null):(version?.version??null),editable:canEdit&&!row.archived,name:source.name,purpose:source.purpose,tags:source.tags,...(source.tag_colors===undefined?{}:{tag_colors:source.tag_colors}),visibility:source.visibility,...(includeContent?{content:(source as Partial<PromptSnapshot>).content!,issues:validatePrompt((source as Partial<PromptSnapshot>).content!)}:{})};
}
async function load(store:PromptStore,actor:Principal,id:string,write=false,allowArchived=false) {
    const row=await store.get(id);
    if(!row||!readable(actor,row)) throw new ManagementFailure('not_found','提示词方案不存在。');
    if(write&&!editable(actor,row)) throw new ManagementFailure('forbidden','无权修改此提示词方案。');
    if(write&&row.archived&&!allowArchived) throw new ManagementFailure('conflict','方案已归档，请先恢复。','prompt_archived');
    return row;
}
function revision(body:Record<string,unknown>,row:PromptRecord) {if(integer(body.revision,1,Number.MAX_SAFE_INTEGER)!==row.revision) throw new ManagementFailure('conflict','草稿已更新，请保留当前输入并刷新比较。','revision_conflict');}
function canonical(value:unknown):string {if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}';return JSON.stringify(value);}
const hash=(value:unknown)=>createHash('sha256').update(canonical(value)).digest('hex');
export class PromptsService {
    constructor(private readonly repository:PromptRepository,private readonly now=()=>new Date().toISOString(),private readonly newId=()=>randomUUID()) {}
    async read(actor:Principal,route:string[],query:Map<string,string>) {
        tenant(actor);
        return this.repository.transaction(async store=>{
            if(route[0]==='tags'&&route.length===1) {
                const sources=(await store.all()).filter(row=>readable(actor,row)).map(row=>({own:editable(actor,row),row:projected(actor,row,false)})).sort((a,b)=>Number(b.own)-Number(a.own)||b.row.updated_at.localeCompare(a.row.updated_at)||a.row.id.localeCompare(b.row.id));
                const tags=new Map<string,{name:string;color?:string}>();
                for(const {row} of sources)for(const name of row.tags)if(!tags.has(name))tags.set(name,{name,...(row.tag_colors&&Object.hasOwn(row.tag_colors,name)?{color:row.tag_colors[name]}:{})});
                return {items:[...tags.values()].sort((a,b)=>a.name.localeCompare(b.name))};
            }
            if(route[0]==='records' && route.length<=2) {
                const scope=tenant(actor);
                if(route.length===2) {const record=await store.fileRecord(scope,route[1]!);if(!record)throw new ManagementFailure('not_found','记录不存在。');return record;}
                const kind=choice(query.get('kind')??'export',['export','send'] as const),page=pageParameter(Number(query.get('page')??1),1000000),page_size=pageParameter(Number(query.get('page_size')??20),100);
                return {...await store.fileRecords(scope,kind,page,page_size),page,page_size};
            }
            if(!route.length) {
                const page=pageParameter(Number(query.get('page')??1),1000000),page_size=pageParameter(Number(query.get('page_size')??20),100);
                const ownership=choice(query.get('ownership')??'all',['all','own','public'] as const),status=choice(query.get('status')??'active',['active','archived','all'] as const),q=(query.get('q')??'').toLocaleLowerCase();
                let selectedTags:unknown=[];
                try { selectedTags=JSON.parse(query.get('tags')??'[]'); } catch { return invalid('标签筛选必须是 JSON 数组。'); }
                if(!Array.isArray(selectedTags)||selectedTags.length>20||selectedTags.some(tag=>typeof tag!=='string'||!tag.trim()||tag.length>100))return invalid('标签筛选最多包含 20 个非空标签，每个不超过 100 字符。');
                const tags=selectedTags as string[];
                const {items,total,tag_options}=await store.list({tenant:tenant(actor),ownership,status,tags,page,pageSize:page_size,...(q?{matches:({name,purpose,tags:rowTags})=>[name,purpose,...rowTags].join('\n').toLocaleLowerCase().includes(q)}:{})});
                return {items:items.map(row=>projected(actor,row,false)),total,page,page_size,tag_options:[...tag_options].sort((a,b)=>a.localeCompare(b))};
            }
            const row=await load(store,actor,route[0]!);
            if(route.length===1)return projected(actor,row);
            if(route[1]==='versions'&&route.length<=3) {
                const versions=editable(actor,row)?row.versions:row.versions.filter(version=>version.visibility==='public');
                if(route.length===2)return {items:[...versions].reverse()};
                const version=versions.find(item=>item.version===Number(route[2]));if(!version)throw new ManagementFailure('not_found','版本不存在。');return version;
            }
            if(route[1]==='operations'&&route.length===3) {
                if(!editable(actor,row)) throw new ManagementFailure('forbidden','无权查询发布操作。');
                const operation=await store.operation(actor.id,row.id,route[2]!);if(!operation)throw new ManagementFailure('not_found','未找到发布结果，可使用同一个操作 ID 重试。');
                const {fingerprint,...result}=operation;return result;
            }
            throw new ManagementFailure('not_found','提示词接口不存在。');
        },true);
    }
    async write(actor:Principal,route:string[],input:unknown,context:PromptRequestContext={source_ip:null,ip_source:'unknown'}) {
        tenant(actor);
        return this.repository.transaction(async store=>{
            if(!route.length) {
                const body=object(input,['name','purpose','tags','tag_colors','visibility','content'],['name','purpose','tags','visibility','content']);
                const row:PromptRecord={...metadata(body,actor),content:promptContent(body.content),id:this.newId(),owner_id:tenant(actor),archived:false,revision:1,updated_at:this.now(),versions:[]};
                await store.put(row);await store.audit(actor.id,row.id,'prompt.create',row.revision);return projected(actor,row);
            }
            const action=route[1];
            const row=await load(store,actor,route[0]!,!['copy','preview','versions'].includes(action??''),action==='restore'||action==='publish');
            if(action==='copy'&&route.length===2) {
                const body=object(input,['name','version'],[]);
                let source:PromptSnapshot=snapshot(row);
                if(body.version!==undefined||!editable(actor,row)) {
                    const version=body.version===undefined?published(row):row.versions.find(version=>version.version===integer(body.version,1,Number.MAX_SAFE_INTEGER));
                    if(!version||(!editable(actor,row)&&version.visibility!=='public'))throw new ManagementFailure('not_found','版本不存在。');source=version;
                }
                const copy:PromptRecord={...structuredClone(snapshot(source)),name:body.name===undefined?source.name+'（副本）':text(body.name,200,'方案名称'),visibility:actor.role!=='superadmin'?'private':source.visibility,id:this.newId(),owner_id:tenant(actor),archived:false,revision:1,updated_at:this.now(),versions:[]};
                if(!copy.name.trim())return invalid('方案名称不能为空。');
                await store.put(copy);await store.audit(actor.id,copy.id,'prompt.copy',1);return projected(actor,copy);
            }
            if(action==='preview'&&route.length===2) {
                if(!editable(actor,row))throw new ManagementFailure('forbidden','公共方案请先复制后编辑。');
                const body=object(input,['content','format','mode','values'],['content','format','mode']);
                return renderPrompt(promptContent(body.content),renderOptions(body));
            }
            if(action==='versions'&&route.length===4&&route[3]==='render') {
                const version=row.versions.find(version=>version.version===Number(route[2])&&(editable(actor,row)||version.visibility==='public'));
                if(!version)throw new ManagementFailure('not_found','版本不存在。');
                const body=object(input,['format','mode','values'],['format','mode']),options=renderOptions(body);
                const {result,filename,content_type}=renderVersionFile(row.id,version,options);
                const record:PromptFileRecord={id:this.newId(),kind:'export',tenant_id:tenant(actor),actor_id:actor.id,actor_name:typeof actor.name==='string'&&actor.name?actor.name:actor.id,created_at:this.now(),...context,prompt_id:row.id,prompt_name:version.name,version:version.version,format:options.format!,mode:options.mode!,filename,content_type,content:result.text,checksum:createHash('sha256').update(result.text,'utf8').digest('hex'),status:'generated',error:null,target_server:null,operation_id:null,verified_at:null};
                await store.saveFileRecord(record);
                return {...result,record_id:record.id,filename:`prompt-${row.id}-v${version.version}-${options.mode}.${options.format==='markdown'?'md':'xml'}`,content_type:options.format==='markdown'?'text/markdown; charset=utf-8':'application/xml; charset=utf-8'};
            }
            if(route.length!==2)throw new ManagementFailure('not_found','提示词接口不存在。');
            if(action==='publish') {
                const body=object(input,['revision','operation_id','note']);const key=text(body.operation_id,100,'操作 ID');if(!/^[A-Za-z0-9_-]{8,100}$/.test(key))return invalid('操作 ID 须为 8–100 位字母、数字、下划线或短横线。','idempotency_key_required');
                const note=text(body.note,2000,'发布说明'),fingerprint=hash({revision:body.revision,note});
                const previous=await store.operation(actor.id,row.id,key);
                if(previous){if(previous.fingerprint!==fingerprint)throw new ManagementFailure('conflict','同一操作 ID 不可用于不同发布内容。','idempotency_conflict');const {fingerprint:_,...result}=previous;return result;}
                if(row.archived)throw new ManagementFailure('conflict','方案已归档，请先恢复。','prompt_archived');
                revision(body,row);
                const issues=validatePrompt(row.content);if(issues.some(issue=>issue.severity==='error'))throw new ManagementFailure('unprocessable','草稿校验未通过，请修正后发布。','prompt_draft_invalid');
                const frozen=snapshot(row),version:PromptVersion={...structuredClone(frozen),version:(row.versions.at(-1)?.version??0)+1,published_at:this.now(),note,checksum:hash(frozen),renderer_version:rendererVersion,revision:row.revision};
                row.versions.push(version);await store.put(row);
                const result={operation_id:key,status:'succeeded' as const,version:version.version};
                await store.saveOperation(actor.id,row.id,{...result,fingerprint});await store.audit(actor.id,row.id,'prompt.publish',row.revision);return result;
            }
            if(action==='save') {
                const body=object(input,['revision','name','purpose','tags','tag_colors','visibility','content'],['revision','name','purpose','tags','visibility','content']);revision(body,row);Object.assign(row,metadata(body,actor,row.tag_colors),{content:promptContent(body.content)});
            } else if(action==='archive'||action==='restore') {
                const body=object(input,['revision']);revision(body,row);row.archived=action==='archive';
            } else if(action==='restore-version') {
                const body=object(input,['revision','version']);revision(body,row);const version=row.versions.find(version=>version.version===integer(body.version,1,Number.MAX_SAFE_INTEGER));if(!version)throw new ManagementFailure('not_found','版本不存在。');Object.assign(row,structuredClone({name:version.name,purpose:version.purpose,tags:version.tags,tag_colors:version.tag_colors??{},visibility:version.visibility,content:version.content}));
            } else throw new ManagementFailure('not_found','提示词接口不存在。');
            row.revision++;row.updated_at=this.now();await store.put(row);await store.audit(actor.id,row.id,'prompt.'+action,row.revision);return projected(actor,row);
        },route[1]==='preview');
    }
}
export function renderOptions(body:Record<string,unknown>):Parameters<typeof renderPrompt>[1] {
    const format=choice(body.format,['markdown','xml'] as const),mode=choice(body.mode,['template','filled'] as const);
    if(body.values!==undefined) {
        const values=object(body.values,['admin','user_profile','user_input'],[]);
        for(const value of Object.values(values))if(!value||typeof value!=='object'||Array.isArray(value)||!jsonValue(value))return invalid('示例值必须按变量来源提供 JSON 对象。');
    }
    return {format,mode,...(body.values===undefined?{}:{values:body.values as NonNullable<Parameters<typeof renderPrompt>[1]['values']>})};
}

/** The same frozen version renderer supplies downloads and outbound delivery bytes. */
export function renderVersionFile(id:string,version:PromptVersion,options:Parameters<typeof renderPrompt>[1],action:'下载'|'发送'='下载') {
    if(version.renderer_version!==rendererVersion)throw new ManagementFailure('conflict','当前渲染器不支持此历史版本。','prompt_renderer_unsupported');
    const result=renderPrompt(version.content,options);
    if(result.issues.some(issue=>issue.severity==='error'))throw new ManagementFailure('unprocessable',`校验未通过，无法${action}。`,'prompt_draft_invalid');
    return {result,filename:`prompt-${id}-v${version.version}-${options.mode}.${options.format==='markdown'?'md':'xml'}`,content_type:options.format==='markdown'?'text/markdown; charset=utf-8':'application/xml; charset=utf-8'};
}
