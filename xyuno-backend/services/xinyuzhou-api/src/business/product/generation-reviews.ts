import { createHash } from 'node:crypto';
import {BusinessError,fields,requireValue,text} from '../rules.js';
import {positive} from './values.js';

import type { DeliveryPosition, GenerationArchiveReader, GenerationArchiveResult, GenerationLookupRow, GenerationMaterial, GenerationStore } from '../ports/generation-reviews.js';
import type { ProductQuery } from '../ports/product-query.js';
import { pagination } from './query.js';

function digest(m:GenerationMaterial) {
    return createHash('sha256').update(JSON.stringify([m.input_text,m.input_images,m.generated_text,m.generated_images,...(m.generated_audio?.length?[m.generated_audio]:[])])).digest('hex');
}
function mediaIds(value:unknown, label:string) {
    if(value===undefined) return [];
    requireValue(Array.isArray(value) && value.length<=32 && value.every(id=>typeof id==='string' && /^asset_[a-f0-9-]{36}$/i.test(id)),
      'invalid_field',label+'必须是有效的素材 ID 列表。');
    return value as string[];
}
function lookupItem(row:GenerationLookupRow, archive:GenerationArchiveResult|null|undefined) {
    const {material,decided_at,id,source_id,source_version,status}=row;
    const applied=status==='approved'||status==='rejected';
    const cancelled=status==='cancelled';
    return {
        id,source_id,source_version,status,attempt_id:id,snapshot_digest:digest(material),
        decision:applied ? {status} : archive?.decision??null,
        execution:{status:applied?'applied':archive?.execution??(archive===undefined?'unconfirmed':'not_started'),
            applied_at:applied?decided_at?.toISOString()??null:null},
        validity:{status:cancelled?'superseded':'valid',invalidated_at:cancelled?decided_at?.toISOString()??null:null},
    };
}
const inboxCursorTime=/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)\.(\d{6})Z$/;
// The inbox order is (decided_at, id). The cursor carries both so that rows approved later with a smaller id are never skipped.
// Cursors of the former id order ("gen_…") are rejected instead of being read as a position, since that would skip results.
function inboxCursor(row:DeliveryPosition) {
    return 'd.'+Buffer.from(JSON.stringify([row.decided_key,row.id])).toString('base64url');
}
function readInboxCursor(cursor:string):DeliveryPosition|null {
    if(!cursor) return null;
    const invalid=()=>new BusinessError('invalid','invalid_pagination','分页标识无效，请从头重新拉取。');
    if(!cursor.startsWith('d.')) throw invalid();
    let tuple:unknown;
    try { tuple=JSON.parse(Buffer.from(cursor.slice(2),'base64url').toString()); }
    catch { throw invalid(); }
    if(!Array.isArray(tuple) || tuple.length!==2) throw invalid();
    const [decided_key,id]=tuple;
    if(typeof decided_key!=='string' || typeof id!=='string' || !/^gen_[a-f0-9]{64}$/.test(id)) throw invalid();
    const parts=inboxCursorTime.exec(decided_key);
    if(!parts) throw invalid();
    // Date rolls impossible dates such as February 31 forward and rejects month 13, so compare the parsed value with the text.
    const parsed=new Date(decided_key.slice(0,19)+'.'+parts[7].slice(0,3)+'Z');
    if(Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,19)!==decided_key.slice(0,19) || Number(parts[1])<1) throw invalid();
    return {decided_key,id};
}
export class GenerationReviews {
    private readonly queuedLookups = new Map<string,{
        ids:Set<string>;
        response:Promise<{items:ReturnType<typeof lookupItem>[];errors:{id:string;code:string}[]}>;
        requests:number;
    }>();

    constructor(private readonly store:GenerationStore,private readonly sign?: (key:string)=>Promise<string>|string,
        private readonly archive?:GenerationArchiveReader) {}
    async submit(tenantScope:string, body:unknown, confirm?:<T>(id:string,run:()=>Promise<T>)=>Promise<T>) {
        fields(body,['tenant_id','account_id','source_id','source_version','input_text','input_images','generated_text','generated_images','generated_audio']);
        const tenant_id=text(body.tenant_id,'tenant_id',160,true), account_id=text(body.account_id,'account_id',160,true);
        requireValue(tenantScope===tenant_id,'permission_denied','不允许跨租户提交。','forbidden');
        const source_id=text(body.source_id,'source_id',160,true),source_version=positive(body.source_version,'source_version',Number.MAX_SAFE_INTEGER);
        const material={
            input_text:body.input_text===undefined?null:text(body.input_text,'input_text',128000), input_images:mediaIds(body.input_images,'输入图片'),
            generated_text:body.generated_text===undefined?null:text(body.generated_text,'generated_text',128000),
            generated_images:mediaIds(body.generated_images,'生成图片'), generated_audio:mediaIds(body.generated_audio,'生成音频'),
        };
        const images=new Set([...material.input_images,...material.generated_images]);
        requireValue(material.generated_audio.every(id=>!images.has(id)),'invalid_asset','同一素材不能同时作为图片和音频提交。');
        const snapshot_digest=digest(material);
        const id='gen_'+createHash('sha256').update(JSON.stringify([tenant_id,account_id,source_id,source_version])).digest('hex');
        const persist=()=>this.store.transaction(async tx=>{
            requireValue(await tx.enabled(),'case_archive_unavailable','尚未启用案卷归档。','unavailable');
            requireValue(await tx.lockOwner(tenant_id,account_id),'account_unavailable','接收账号不存在或已停用。','missing');
            const previous=await tx.find(account_id,source_id,source_version);
            if(previous) {
                requireValue(Object.entries(material).every(([key,value])=>JSON.stringify(key==='generated_audio' ? previous.material.generated_audio??[] : previous.material[key as keyof GenerationMaterial])===JSON.stringify(value)),
                    'idempotency_conflict','同一来源版本的提交材料不同。','conflict');
                return {id:previous.id,status:previous.status,source_version,snapshot_digest,attempt_id:previous.id};
            }
            requireValue((await tx.latest(account_id,source_id)??0)<source_version,'case_superseded','该业务已有更新的提交。','conflict');
            const ids=[...new Set([...images,...material.generated_audio])];
            requireValue(await tx.retain(id,account_id,ids,[...material.generated_images,...material.generated_audio],material.generated_audio)===ids.length,
                'invalid_asset','素材无效：输入须属于接收账号，生成图片和音频须通过私有暂存上传。');
            await tx.supersede(account_id,source_id);
            await tx.create(id,{tenant_id,account_id,source_id,source_version,...material});
            return {id,status:'pending',source_version,snapshot_digest,attempt_id:id};
        });
        return confirm ? confirm(id,persist) : persist();
    }
    async lookup(tenant:string,ids:unknown) {
        requireValue(Array.isArray(ids) && ids.length>0 && ids.length<=100 && ids.every(id=>typeof id==='string' && /^gen_[a-f0-9]{64}$/.test(id)), 'invalid_field','审核 ID 列表无效。');
        const requested=[...new Set(ids as string[])].sort();
        let batch=this.queuedLookups.get(tenant);
        const queuedIds=batch?.ids;
        if(!batch || batch.requests>=100 || batch.ids.size+requested.filter(id=>!queuedIds?.has(id)).length>100) {
            const next={
                ids:new Set<string>(), requests:0,
                response:new Promise<Awaited<ReturnType<GenerationReviews['readLookup']>>>((resolve,reject)=>{
                    setImmediate(()=>{
                        // Only requests admitted before the read starts can share its result.
                        if(this.queuedLookups.get(tenant)===next) this.queuedLookups.delete(tenant);
                        this.readLookup(tenant,[...next.ids].sort()).then(resolve,reject);
                    });
                }),
            };
            this.queuedLookups.set(tenant,next);
            batch=next;
        }
        for(const id of requested) batch.ids.add(id);
        batch.requests++;
        const result=await batch.response;
        const included=new Set(requested);
        return {items:result.items.filter(row=>included.has(row.id)),errors:result.errors.filter(row=>included.has(row.id))};
    }
    private async readLookup(tenant:string,requested:string[]) {
        const rows=await this.store.lookup(tenant,requested);
        const unresolved=rows.filter(row=>row.status==='pending'||row.status==='cancelled').map(row=>row.id);
        const archive=this.archive && unresolved.length ? await this.archive(tenant,unresolved) : undefined;
        const visible=new Set(rows.map(row=>row.id));
        const unavailable=new Set(archive ? unresolved.filter(id=>!archive.has(id)) : []);
        const errors=requested.flatMap(id=>{
            if(!visible.has(id)) return [{id,code:'not_found'}];
            if(unavailable.has(id)) return [{id,code:'lookup_unavailable'}];
            return [];
        });
        return {items:rows.map(row=>lookupItem(row, archive ? archive.get(row.id) : null)),errors};
    }
    async inbox(owner:string,query:ProductQuery) {
        const {cursor,limit}=pagination(query);
        const rows=await this.store.delivered(owner,readInboxCursor(cursor),limit+1);
        const items=rows.slice(0,limit),last=items.at(-1);
        // end_cursor is the position after the last item of this page, also on the final page, so a client can resume with it later.
        const end_cursor=last ? inboxCursor(last) : null;
        return {next_cursor:rows.length>limit ? end_cursor : null,end_cursor,items:await Promise.all(items.map(async ({assets,audio,decided_key,...row})=>({
            ...row, ...(audio?.length && {audio:await Promise.all(audio.map(async asset=>({id:asset.id,url:this.sign?await this.sign(asset.object_key):null})))}),
            images:await Promise.all(assets.map(async asset=>({
                id:asset.id,width:asset.width,height:asset.height,url:this.sign?await this.sign(asset.object_key):null,
            }))),
        })))};
    }
}
