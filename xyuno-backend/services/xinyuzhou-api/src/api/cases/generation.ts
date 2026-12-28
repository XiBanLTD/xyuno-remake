import express, {type Express} from 'express';
import {hash} from 'node:crypto';
import {asHttpFailure} from '../failures.js';
import {BusinessError,fields,text} from '../errors.js';
import {sendEnvelope,sendEnvelopeFailure} from '../internal-envelope.js';
import {generationNotificationRequest} from '../../business/cases/generation-notifications.js';
import {generationNotificationsPath,type GenerationNotificationExchange} from '../../shared/generation-notifications.js';

export type GenerationCredentials=Record<string,string|Record<string,string>>;
export const generationIngressPath='/internal/v1/generation-reviews';
export function generationIngress(tokens:GenerationCredentials|(()=>GenerationCredentials|Promise<GenerationCredentials>), reserved:(string|undefined)[], submit:(tenant:string,body:unknown)=>Promise<unknown>,
    stage:(tenant:string,account:string,key:unknown,data:unknown,audio?:boolean)=>Promise<unknown>,
    lookup?:(tenant:string,ids:unknown)=>Promise<unknown>, notifications?:GenerationNotificationExchange) {
    const digest=(value:string)=>hash('sha256',value,'hex');
    const credentials=async()=>{
        const principals=new Map<string,{tenant:string;node:string}>();
        for(const [tenant,value] of Object.entries(typeof tokens==='function'?await tokens():tokens)) {
            const nodes=typeof value==='string'?{legacy:value}:value;
            if(!tenant.trim() || tenant.length>160 || !nodes || typeof nodes!=='object' || Array.isArray(nodes)) throw Error('Invalid generation tenant credentials');
            for(const [node,token] of Object.entries(nodes)) {
                if(!node.trim() || node.length>160 || typeof token!=='string' || Buffer.byteLength(token)<32 || reserved.includes(token))
                    throw Error('Generation submission requires distinct tenant credentials');
                const tokenDigest=digest(token);
                if(principals.has(tokenDigest)) throw Error('Generation submission requires distinct tenant credentials');
                principals.set(tokenDigest,{tenant,node});
            }
        }
        return principals;
    };

    return (app:Express)=>app.post([generationIngressPath,'/internal/v1/generation-assets',generationIngressPath+'/lookup',generationNotificationsPath],async(req,res,next)=>{
        const auth=req.get('authorization');
        let principal:{tenant:string;node:string}|undefined;
        try { principal=auth?.startsWith('Bearer ')?(await credentials()).get(digest(auth.slice(7))):undefined; } catch { /* Fail closed on invalid or unreadable credentials. */ }
        if(!principal) { sendEnvelopeFailure(res,401,'unauthorized','生成内容提交凭据无效。');return; }
        res.locals.generationPrincipal=principal;
        next();
    },express.json({limit:'15mb',strict:false}),async(req,res)=>{
        try {
            const {tenant,node}:{tenant:string;node:string}=res.locals.generationPrincipal;
            let data:unknown;
            const path=req.path.replace(/\/$/,'');
            if(path===generationNotificationsPath) {
                res.set('Cache-Control','no-store');
                if(!notifications) throw new BusinessError(404,'not_found','审核通知未启用。');
                data=await notifications(tenant,node,generationNotificationRequest(req.body));
            } else if(path===generationIngressPath+'/lookup') {
                res.set('Cache-Control','no-store');
                if(!lookup) throw new BusinessError(404,'not_found','查询未启用。');
                fields(req.body,['ids']);
                data=await lookup(tenant,req.body.ids);
            } else if(path===generationIngressPath) data=await submit(tenant,req.body);
            else {
                fields(req.body,['account_id','data','media_type']);
                if(req.body.media_type!==undefined && req.body.media_type!=='audio/wav')
                    throw new BusinessError(400,'invalid_audio','只支持音频类型 audio/wav。');
                data=await stage(tenant,text(req.body.account_id,'account_id',160,true),req.get('Idempotency-Key'),req.body.data,req.body.media_type==='audio/wav');
            }
            sendEnvelope(res,data);
        } catch(error) {
            const failure=asHttpFailure(error);
            const e=failure instanceof BusinessError?failure:new BusinessError(500,'internal_error','生成内容提交失败。');
            sendEnvelopeFailure(res,e.status,e.code,e.message,e.details);
        }
    });
}
