import { createHash } from 'node:crypto';
import {fields,requireValue,text} from '../rules.js';
import {page,positive} from './values.js';

import type { GenerationMaterial, GenerationStore } from '../ports/generation-reviews.js';
import type { ProductQuery } from '../ports/product-query.js';
import { pagination } from './query.js';

function digest(m:GenerationMaterial) {
    return createHash('sha256').update(JSON.stringify([m.input_text,m.input_images,m.generated_text,m.generated_images])).digest('hex');
}
function images(value:unknown) {
    if(value===undefined) return [];
    requireValue(Array.isArray(value) && value.length<=32 && value.every(id=>typeof id==='string' && /^asset_[a-f0-9-]{36}$/i.test(id)),
      'invalid_field','图片必须是有效的素材 ID 列表。');
    return value as string[];
}
export class GenerationReviews {
    constructor(private readonly store:GenerationStore,private readonly sign?: (key:string)=>Promise<string>|string) {}
    async submit(tenantScope:string, body:unknown, confirm?:<T>(id:string,run:()=>Promise<T>)=>Promise<T>) {
        fields(body,['tenant_id','account_id','source_id','source_version','input_text','input_images','generated_text','generated_images']);
        const tenant_id=text(body.tenant_id,'tenant_id',160,true), account_id=text(body.account_id,'account_id',160,true);
        requireValue(tenantScope===tenant_id,'permission_denied','不允许跨租户提交。','forbidden');
        const source_id=text(body.source_id,'source_id',160,true),source_version=positive(body.source_version,'source_version',Number.MAX_SAFE_INTEGER);
        const material:GenerationMaterial={
            input_text:body.input_text===undefined?null:text(body.input_text,'input_text',128000), input_images:images(body.input_images),
            generated_text:body.generated_text===undefined?null:text(body.generated_text,'generated_text',128000), generated_images:images(body.generated_images),
        };
        const snapshot_digest=digest(material);
        const id='gen_'+createHash('sha256').update(JSON.stringify([tenant_id,account_id,source_id,source_version])).digest('hex');
        const persist=()=>this.store.transaction(async tx=>{
            requireValue(await tx.enabled(),'case_archive_unavailable','尚未启用案卷归档。','unavailable');
            requireValue(await tx.lockOwner(tenant_id,account_id),'account_unavailable','接收账号不存在或已停用。','missing');
            const previous=await tx.find(account_id,source_id,source_version);
            if(previous) {
                requireValue(Object.entries(material).every(([key,value])=>JSON.stringify(previous.material[key as keyof GenerationMaterial])===JSON.stringify(value)),
                    'idempotency_conflict','同一来源版本的提交材料不同。','conflict');
                return {id:previous.id,status:previous.status,source_version,snapshot_digest,attempt_id:previous.id};
            }
            requireValue((await tx.latest(account_id,source_id)??0)<source_version,'case_superseded','该业务已有更新的提交。','conflict');
            const ids=[...new Set([...material.input_images,...material.generated_images])];
            requireValue(await tx.retain(id,account_id,ids,material.generated_images)===ids.length,'invalid_asset','素材无效：输入须属于接收账号，生成图须通过私有暂存上传。');
            await tx.supersede(account_id,source_id);
            await tx.create(id,{tenant_id,account_id,source_id,source_version,...material});
            return {id,status:'pending',source_version,snapshot_digest,attempt_id:id};
        });
        return confirm ? confirm(id,persist) : persist();
    }
    async lookup(tenant:string,ids:unknown) {
        requireValue(Array.isArray(ids) && ids.length>0 && ids.length<=100 && ids.every(id=>typeof id==='string' && /^gen_[a-f0-9]{64}$/.test(id)), 'invalid_field','审核 ID 列表无效。');
        return {items:(await this.store.lookup(tenant,[...new Set(ids as string[])])).map(({material,...row})=>({...row,attempt_id:row.id,snapshot_digest:digest(material)}))};
    }
    async inbox(owner:string,query:ProductQuery) {
        const {cursor,limit}=pagination(query);
        const result=page(await this.store.delivered(owner,cursor,limit+1),limit);
        return {...result,items:await Promise.all(result.items.map(async ({assets,...row})=>({
            ...row, images:await Promise.all(assets.map(async asset=>({
                id:asset.id,width:asset.width,height:asset.height,url:this.sign?await this.sign(asset.object_key):null,
            }))),
        })))};
    }
}
