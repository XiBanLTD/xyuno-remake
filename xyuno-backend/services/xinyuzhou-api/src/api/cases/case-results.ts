import type express from 'express';
import type { WorkflowService } from '../../business/cases/workflows.js';
import { legacyAsync } from '../failures.js';
/** Client reads a case's review outcome through the communication node (client-to-business), read-only. */
export const caseResultsPath = '/internal/v1/case-results/:domain/:caseId';
export function registerCaseResults(app: express.Express, service: WorkflowService, ready: () => Promise<void>) {
    app.get(caseResultsPath, async (req, res) => {
        await ready();
        const attempt = typeof req.query.attempt_id === 'string' ? req.query.attempt_id : undefined;
        const data = await legacyAsync(() => service.caseResult(req.params.domain, req.params.caseId, attempt));
        res.set('Cache-Control', 'no-store').json({ code: 'ok', data, message: '成功' });
    });
}
