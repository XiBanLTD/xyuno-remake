import type { ListSort } from './list-sort.js';
import type { FailureKind } from '../rules.js';
export interface BillingAccount {
    id?: string;
    tenant_id?: string;
    upstream_user_id?: string | null;
}
export type BillingOwner = [
    tenant: string,
    user: string
];
export interface BillingValue extends Record<string, unknown> {
    id?: string | number;
}
export interface BillingWallet extends Record<string, unknown> {
    balance: number;
    held: number;
    available: number;
}
export interface BillingOutcome {
    value: BillingValue;
    failure?: {
        kind: FailureKind;
        code: string;
    };
}
export interface BillingAdjustment {
    operationId: unknown;
    amount: number;
    reason: unknown;
    metadata?: unknown;
}
export interface PriceInput {
    model: string;
    mode: string;
    enabled: boolean;
    unit_price: number;
    input_price: number;
    output_price: number;
    max_charge: number;
    actor: string;
}
export interface BillingRepository {
    owner(id: string): Promise<BillingOwner | undefined>;
    wallet(owner: BillingOwner): Promise<BillingWallet>;
    entries(owner: BillingOwner, cursor: unknown, limit: number, order?: ListSort,kinds?:string,entryId?:string): Promise<BillingValue[]>;
    adjust(owner: BillingOwner, operation: unknown, amount: number, reason: unknown, metadata: string): Promise<BillingOutcome>;
    prices(): Promise<BillingValue[]>;
    lockPrice(model: string): Promise<void>;
    priceRevision(model: string): Promise<number | undefined>;
    savePrice(input: PriceInput): Promise<BillingValue>;
    reconcile(): Promise<BillingOutcome>;
}
export interface BillingUnit {
    read: BillingRepository;
    transaction<T>(run: (repository: BillingRepository) => Promise<T>): Promise<T>;
    migrate(): Promise<void>;
}
