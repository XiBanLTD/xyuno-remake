import express, {type Express} from 'express';
import {createHash} from 'node:crypto';
import {asHttpFailure} from '../failures.js';
import {BusinessError,fields,text} from '../errors.js';

export const generationIngressPath='/internal/v1/generation-reviews';
export function generationIngress(tokens:Record<string,string>, reserved:(string|undefined)[], submit:(tenant:string,body:unknown)=>Promise<unknown>,
    stage:(tenant:string,account:string,key:unknown,data:unknown)=>Promise<unknown>) {
    const tenantOf=new Map<string,string>();
    const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
    for(const [tenant,token] of Object.entries(tokens)) {
        if(!tenant.trim() || tenant.length>160 || typeof token!=='string' || Buffer.byteLength(token)<32 || reserved.includes(token) || tenantOf.has(digest(token)))
            throw Error('Generation submission requires distinct tenant credentials');
        tenantOf.set(digest(token),tenant);
    }
    return (app:Express)=>app.post([generationIngressPath,'/internal/v1/generation-assets'],(req,res,next)=>{
        const auth=req.get('authorization');
        const tenant=auth?.startsWith('Bearer ')?tenantOf.get(digest(auth.slice(7))):undefined;
        if(!tenant) { res.status(401).json({code:'unauthorized',data:null,message:'生成内容提交凭据无效。'});return; }
        res.locals.generationTenant=tenant;
        next();
    },express.json({limit:'15mb',strict:false}),async(req,res)=>{
        try {
            const tenant:string=res.locals.generationTenant;
            let data:unknown;
            if(req.path===generationIngressPath) data=await submit(tenant,req.body);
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
