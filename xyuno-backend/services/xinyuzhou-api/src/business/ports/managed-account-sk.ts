export interface ManagedSkAccount {
    id: string;
    tenant_id: string;
    upstream_user_id: string | null;
    product_status: string;
    has_email: boolean;
    allocation_subject: string | null;
}
export interface ManagedSkIntent {
    account_id: string;
    operation_id: string;
    actor_id: string;
    action: 'issue' | 'reset';
    tenant_id: string;
    app_id: string;
    device_id: string | null;
    key_id: string | null;
    subject: string | null;
    state: 'pending' | 'completed' | 'rejected';
}
export interface ManagedSkStatus {
    applications: { id: string; name: string }[];
    binding: { app_id: string; device_id: string; key_id: string } | null;
}
export interface ManagedSkDelivery {
    app_id: string;
    tenant_id: string;
    device_id: string;
    key_id: string;
    issued_sk: string;
}
export type ManagedSkInput = {action:'inspect'; account_id:string; tenant_id:string; device_id:string|null}
    | Omit<ManagedSkIntent,'state'|'device_id'|'key_id'> & {device_id?:string|null;key_id?:string|null} | {action:'receipt';account_id:string;tenant_id:string;operation_id:string;actor_id:string};
export interface AccountSkPlatform {
    inspect(account: ManagedSkAccount): Promise<ManagedSkStatus>;
    apply(intent: ManagedSkIntent): Promise<ManagedSkDelivery>;
    receipt(intent: ManagedSkIntent): Promise<ManagedSkDelivery | null>;
}
export interface ManagedSkRepository {
    skAccount(accountId:string, lock?:boolean): Promise<ManagedSkAccount | undefined>;
    skIntent(accountId:string, operationId?:string): Promise<ManagedSkIntent | undefined>;
    skApp(accountId:string): Promise<string | undefined>;
    saveSkIntent(intent:ManagedSkIntent): Promise<void>;
    finishManagedSk(intent:ManagedSkIntent, allocation:ManagedSkDelivery, credential:string): Promise<void>;
    rejectSkIntent(intent:ManagedSkIntent): Promise<void>;
}
