import { JobsService } from '../../business/jobs/service.js';
import type { JobAccount } from '../../business/ports/jobs.js';
import { legacyAsync } from '../failures.js';
export class JobsController extends JobsService {
    override enqueue(account: JobAccount, id: string, kind: string, body: unknown, key: unknown) { return legacyAsync(() => super.enqueue(account, id, kind, body, key)); }
    override assist(account: JobAccount, kind: string, body: unknown, key: unknown) { return legacyAsync(() => super.assist(account, kind, body, key)); }
    override cancel(account: JobAccount, id: string, key: unknown) { return legacyAsync(() => super.cancel(account, id, key)); }
    override get(account: JobAccount, id: string) { return legacyAsync(() => super.get(account, id)); }
}
