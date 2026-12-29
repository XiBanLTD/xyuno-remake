import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Database } from '../data/database.js';
import { PgPaymentUnit } from '../data/repositories/payments.js';
import { PaymentService } from '../business/payments/service.js';
import { PaymentRecovery } from '../business/payments/recovery.js';
import { paymentSetup, type PaymentSetup } from '../infrastructure/payments/config.js';
import type { Transport } from '../infrastructure/payments/wechat.js';
import { paymentNotify, notifyPaths } from '../api/payments/notify.js';
import type { BillingService } from './billing.js';
import { paymentScope } from './payment-scope.js';
import type { PayAccount } from '../business/ports/payments.js';
import type { ChannelName } from '../business/payments/channel.js';
export interface PaymentRuntime {
    setup: PaymentSetup;
    unit: PgPaymentUnit;
    service: PaymentService;
    recovery: PaymentRecovery;
    /** Exact-path handlers for the public notification endpoints, by request path. */
    notify: ReadonlyMap<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>;
}
type Enforce = (account: PayAccount, connection: unknown) => Promise<unknown>;
/**
 * The payment runtime. Channels exist only for the merchants the environment names; with none, the catalog is empty and
 * no endpoint can start a payment. Recovery is created here but started only by the one worker.
 */
export function createPayments(db: Database, billing: BillingService, setup: PaymentSetup, enforce?: Enforce): PaymentRuntime {
    const unit = new PgPaymentUnit(db, billing.schema, paymentScope(billing, enforce as Parameters<typeof paymentScope>[1]));
    const channels = new Map<ChannelName, (typeof setup.channels)[number]>(setup.channels.map(c => [c.channel, c]));
    const service = new PaymentService(unit, channels, { processing: setup.processing, newOrders: setup.newOrders });
    const handler = paymentNotify(channels, service);
    const notify = new Map([...Object.entries(notifyPaths)].filter(([, name]) => channels.has(name)).map(([path, name]) => [path, (req: IncomingMessage, res: ServerResponse) => handler(name, req, res)] as const));
    return { setup, unit, service, recovery: new PaymentRecovery(service), notify };
}
export { paymentSetup };
export type { Transport };
