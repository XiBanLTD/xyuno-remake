import express from 'express';
import type { WorkflowService } from '../../business/cases/workflows.js';
import { legacyAsync } from '../failures.js';
import { fields, requireValue } from '../errors.js';
import { generationCaseResultsPath } from '../../shared/generation-case-results.js';
/** Client reads a case's review outcome through the communication node (client-to-business), read-only. */
export const caseResultsPath = '/internal/v1/case-results/:domain/:caseId';
export function registerCaseResults(app: express.Express, service: WorkflowService, ready: () => Promise<void>) {
    app.post(generationCaseResultsPath, express.json({limit:'16kb',strict:false}), async (req,res)=>{
        await ready();
        fields(req.body,['tenant_id','ids']);
        const data=await legacyAsync(()=>service.generationCaseResults(req.body.tenant_id,req.body.ids));
        res.set('Cache-Control','no-store').json({code:'ok',data,message:'成功'});
    });
    app.get(caseResultsPath, async (req, res) => {
        await ready();
        const {attempt_id:attempt,tenant_id:tenant}=req.query;
        requireValue(attempt===undefined||typeof attempt==='string','invalid_field','审核轮次无效。');
        requireValue(tenant===undefined||typeof tenant==='string','invalid_field','租户无效。');
        const data = await legacyAsync(() => service.caseResult(req.params.domain, req.params.caseId, attempt, tenant));
        res.set('Cache-Control', 'no-store').json({ code: 'ok', data, message: '成功' });
    });
}
