import type { Express } from 'express';
import type { createBusinessApi } from './application.js';
import { PgCaseEnrichment } from '../data/cases/enrichment.js';
import { CaseEnrichment } from '../business/cases/enrichment.js';
import { registerCaseEnrichment } from '../api/cases/enrichment.js';
export function createCaseEnrichment(runtime: Pick<ReturnType<typeof createBusinessApi>,'db'|'assets'|'ready'>) {
    const storage=runtime.assets.storage;
    const service=new CaseEnrichment(new PgCaseEnrichment(runtime.db),storage?key=>storage.sign(key):undefined);
    return (app:Express)=>registerCaseEnrichment(app,runtime.ready,service);
}
