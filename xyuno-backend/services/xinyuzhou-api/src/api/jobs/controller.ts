import { JobsService } from '../../business/jobs/service.js';
import type { JobAccount } from '../../business/ports/jobs.js';
import { jobHttpAsync } from './errors.js';
export class JobsController extends JobsService {
    override enqueue(account: JobAccount, id: string, kind: string, body: unknown, key: unknown) { return jobHttpAsync(() => super.enqueue(account, id, kind, body, key)); }
    override assist(account: JobAccount, kind: string, body: unknown, key: unknown) { return jobHttpAsync(() => super.assist(account, kind, body, key)); }
    override support(account: JobAccount, body: unknown, key: unknown) { return jobHttpAsync(() => super.support(account, body, key)); }
    override cancel(account: JobAccount, id: string, key: unknown) { return jobHttpAsync(() => super.cancel(account, id, key)); }
    override get(account: JobAccount, id: string) { return jobHttpAsync(() => super.get(account, id)); }
}
