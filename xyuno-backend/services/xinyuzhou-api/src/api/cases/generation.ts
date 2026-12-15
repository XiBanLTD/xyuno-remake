import express, {type Express} from 'express';
import {createHash} from 'node:crypto';
import {asHttpFailure} from '../failures.js';
import {BusinessError,fields,text} from '../errors.js';

export type GenerationCredentials=Record<string,string|Record<string,string>>;
export const generationIngressPath='/internal/v1/generation-reviews';
export function generationIngress(tokens:GenerationCredentials|(()=>GenerationCredentials|Promise<GenerationCredentials>), reserved:(string|undefined)[], submit:(tenant:string,body:unknown)=>Promise<unknown>,
    stage:(tenant:string,account:string,key:unknown,data:unknown)=>Promise<unknown>,
    lookup?:(tenant:string,ids:unknown)=>Promise<unknown>) {
    const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
    const credentials=async()=>{
        const tenantOf=new Map<string,string>();
        for(const [tenant,value] of Object.entries(typeof tokens==='function'?await tokens():tokens)) {
            const nodes=typeof value==='string'?{legacy:value}:value;
            if(!tenant.trim() || tenant.length>160 || !nodes || typeof nodes!=='object' || Array.isArray(nodes)) throw Error('Invalid generation tenant credentials');
            for(const [node,token] of Object.entries(nodes)) {
                if(!node.trim() || typeof token!=='string' || Buffer.byteLength(token)<32 || reserved.includes(token) || tenantOf.has(digest(token)))
                    throw Error('Generation submission requires distinct tenant credentials');
                tenantOf.set(digest(token),tenant);
            }
        }
        return tenantOf;
    };

    return (app:Express)=>app.post([generationIngressPath,'/internal/v1/generation-assets',generationIngressPath+'/lookup'],async(req,res,next)=>{
        const auth=req.get('authorization');
        let tenant:string|undefined;
        try { tenant=auth?.startsWith('Bearer ')?(await credentials()).get(digest(auth.slice(7))):undefined; } catch { /* Fail closed on invalid or unreadable credentials. */ }
        if(!tenant) { res.status(401).json({code:'unauthorized',data:null,message:'生成内容提交凭据无效。'});return; }
        res.locals.generationTenant=tenant;
        next();
    },express.json({limit:'15mb',strict:false}),async(req,res)=>{
        try {
            const tenant:string=res.locals.generationTenant;
            let data:unknown;
            const path=req.path.replace(/\/$/,'');
            if(path===generationIngressPath+'/lookup') {
                if(!lookup) throw new BusinessError(404,'not_found','查询未启用。');
                fields(req.body,['ids']);
                data=await lookup(tenant,req.body.ids);
            } else if(path===generationIngressPath) data=await submit(tenant,req.body);
            else {
                fields(req.body,['account_id','data']);
                data=await stage(tenant,text(req.body.account_id,'account_id',160,true),req.get('Idempotency-Key'),req.body.data);
            }
            res.json({code:'ok',data,message:'成功'});
        } catch(error) {
            const failure=asHttpFailure(error);
            const e=failure instanceof BusinessError?failure:new BusinessError(500,'internal_error','生成内容提交失败。');
            res.status(e.status).json({code:e.code,data:null,message:e.message});
        }
    });
}
