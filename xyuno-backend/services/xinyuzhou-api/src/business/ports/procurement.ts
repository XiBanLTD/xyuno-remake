export interface PurchaseAccount {
    id: string; name: string; vendor: string; unit: string; revision: number;
}
export type PurchaseResult = Record<string, unknown>;
export interface PurchaseRepository {
    accounts(): Promise<PurchaseResult[]>;
    report(day: string): Promise<PurchaseResult[]>;
    account(id: string): Promise<PurchaseAccount | undefined>;
    create(id: string, name: string, vendor: string, unit: string, threshold: string): Promise<boolean>;
    threshold(id: string, threshold: string, revision: number): Promise<boolean>;
    link(id: string, provider: string): Promise<boolean>;
    rate(id: string, model: string, prices: string[]): Promise<void>;
    bill(id: string, day: string, ref: string, amount: string): Promise<boolean>;
    balance(id: string, ref: string, value: BalanceReading, at: string, source: string): Promise<boolean>;
    claim(id: string, operation: string): Promise<boolean>;
    secret(id: string): Promise<string | undefined>;
    finishSync(id: string, operation: string, success: boolean): Promise<boolean>;
    due(): Promise<string[]>;
    operation(id: string): Promise<{ fingerprint: string; result: PurchaseResult } | undefined>;
    lock(id: string): Promise<void>;
    saveOperation(id: string, fingerprint: string, result: PurchaseResult): Promise<void>;
}
export interface BalanceReading { balance: string; paid?: string; granted?: string; available?: boolean }
export interface PurchaseUnit {
    read: PurchaseRepository;
    transaction<T>(fn: (repo: PurchaseRepository) => Promise<T>): Promise<T>;
}
