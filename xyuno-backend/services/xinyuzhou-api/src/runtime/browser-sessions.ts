import { DurableSignals } from '../data/repositories/durable-signals.js';
import type { Database } from '../data/database.js';
import type { BrowserCredential, BrowserAccount } from '../business/ports/browser-sessions.js';
import { PgBrowserSessionUnit } from '../data/repositories/browser-sessions.js';
import { BrowserSessionsService } from '../business/auth/browser-sessions.js';
import { BrowserSessionsController } from '../api/auth/browser-sessions.js';
export function createBrowserSessions(db: Database, credential: BrowserCredential, identity: {
    authenticate(request: {
        headers: {
            authorization: string;
        };
    }): Promise<BrowserAccount>;
}, config?: {
    publicOrigin?: string;
} | null) { const unit = new PgBrowserSessionUnit(db); return new BrowserSessionsController(new BrowserSessionsService(unit, credential, { authenticate: authorization => identity.authenticate({ headers: { authorization } }) }, config, new DurableSignals(db, 'sessions')), () => unit.migrate()); }
