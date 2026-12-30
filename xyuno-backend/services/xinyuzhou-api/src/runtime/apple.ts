import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Database } from '../data/database.js';
import { PgAppleUnit } from '../data/repositories/apple.js';
import { AppleService, type VerifyPayload } from '../business/apple/service.js';
import { BusinessError } from '../business/rules.js';
import { loadApple } from '../infrastructure/apple/config.js';
import { verifyJws, AppleSignatureInvalid } from '../infrastructure/apple/jws.js';
import type { AppleConfig } from '../business/apple/types.js';
import { appleNotify, appleNotifyPath } from '../api/payments/apple-notify.js';
import type { BillingService } from './billing.js';
import { paymentScope } from './payment-scope.js';
import type { PayAccount } from '../business/ports/payments.js';
export interface AppleRuntime {
    config: AppleConfig;
    unit: PgAppleUnit;
    service: AppleService;
    /** The public notification handler by exact request path. */
    notify: ReadonlyMap<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>;
}
type Enforce = (account: PayAccount, connection: unknown) => Promise<unknown>;
/** The one place the infrastructure's verifier meets the business layer: a failed signature becomes a 400 whose message names nothing. */
export const offlineVerifier = (config: AppleConfig): VerifyPayload => compact => {
    try { return verifyJws(compact, { rootFingerprint: config.rootFingerprint }); }
    catch (error) { if (error instanceof AppleSignatureInvalid) throw new BusinessError('invalid', 'invalid_signature', '交易凭证无效。'); throw error; }
};
/**
 * The Apple channel. Without a complete configuration there is none: no order can be made and the notification path answers 503.
 * Recovery is created by the caller and started only by the one worker.
 */
export function createApple(db: Database, billing: BillingService, env: Readonly<Record<string, string | undefined>>, enforce?: Enforce): AppleRuntime | undefined {
    const config = loadApple(env);
    if (!config) return undefined;
    const unit = new PgAppleUnit(db, billing.schema, paymentScope(billing, enforce as Parameters<typeof paymentScope>[1]));
    const service = new AppleService(unit, config, offlineVerifier(config));
    return { config, unit, service, notify: new Map([[appleNotifyPath, appleNotify(service)]]) };
}
export const unavailableNotify: AppleRuntime['notify'] = new Map([[appleNotifyPath, appleNotify(undefined)]]);
