export type ControlListOrder = { field: string; direction: 'asc'|'desc' };
export interface ControlActor {
    id: string;
    role: string;
    tenant_id?: string | null;
}
export interface ControlAccount {
    tenant_id: string;
    applicationId?: string;
}
export interface CapabilityPolicy extends Record<string, unknown> {
    id: string;
    capability_id: string;
    scope_key: string;
    tenant_id: string | null;
    app_id: string | null;
    configuration_id: string | null;
    state: string;
    enabled: boolean;
    revision: number;
    updated_by: string;
    updated_at: Date;
}
export interface PublicCapability {
    id: string | null;
    capability_id: string;
    enabled: boolean;
    state: string;
    tenant_id: string | null;
    app_id: string | null;
    configuration_id: string | null;
    revision: number;
    updated_at: Date | null;
}
export interface ControlTask extends Record<string, unknown> {
    id: string;
    conversation_id: string | null;
    status: string;
    kind: string;
    action?: string;
    phase?: string;
    action_id?: string | null;
    request_id: string;
    result: unknown;
    error: unknown;
    account_id?: string;
    tenant_id?: string;
    attempts?: number;
    created_at?: Date;
    updated_at?: Date;
}
export interface ActionRecord extends Record<string, unknown> {
    id: string;
    action_id: string;
    task_id: string | null;
    status: string;
    result: unknown;
    metadata: Record<string, unknown>;
}
export interface ActionDetails {
    action_id?: string;
    action?: string;
    capability_id?: string | null;
    actor_id?: string | null;
    actor_role?: string | null;
    account_id?: string | null;
    tenant_id?: string | null;
    app_id?: string | null;
    api_path?: string | null;
    source?: string | null;
    task_id?: string | null;
    request_id?: string | null;
    provider?: string | null;
    status?: string;
    result?: unknown;
    metadata?: unknown;
}
export interface NewAction {
    id: string;
    action_id: string;
    action: string;
    capability_id: string | null;
    actor_id: string | null;
    actor_role: string | null;
    account_id: string | null;
    tenant_id: string | null;
    app_id: string | null;
    api_path: string | null;
    source: string;
    task_id: string | null;
    request_id: string | null;
    provider: string | null;
    status: string;
    result: string | undefined;
    metadata: string | undefined;
}
export interface PolicyValues {
    id: string;
    capability: string;
    scopeKey: string;
    tenant: string | null;
    app: string | null;
    configuration: string | null;
    state: string;
    enabled: boolean;
    actor: string;
}
export interface ControlRepository {
    effective(capability: string, tenant: string, app: string, configuration: string): Promise<CapabilityPolicy[]>;
    listPolicies(tenant: string | null): Promise<CapabilityPolicy[]>;
    lockPolicyWrites(): Promise<void>;
    findReplay(actionId: string): Promise<Pick<ActionRecord, 'result' | 'metadata'> | undefined>;
    lockPolicy(id: string): Promise<CapabilityPolicy | undefined>;
    findScope(key: string): Promise<{
        id: string;
    } | undefined>;
    savePolicy(values: PolicyValues, update: boolean): Promise<CapabilityPolicy>;
    recordAction(details: NewAction): Promise<ActionRecord>;
    updateTaskActions(id: string, status: string, result: string | undefined, metadata: string): Promise<void>;
    updateNamedAction(id: string, status: string, result: string | undefined, metadata: string): Promise<void>;
    taskKinds(tenant: string | null): Promise<string[]>;
    listTasks(tenant: string | null, status: string, limit: number, offset?: number, order?: ControlListOrder, statuses?: string, kinds?: string): Promise<(ControlTask & { total: number })[]>;
    listActions(tenant: string | null, action: string, limit: number, offset?: number, order?: ControlListOrder, statuses?: string): Promise<(ActionRecord & { total: number })[]>;
}
export interface ControlUnitOfWork {
    readonly repository: ControlRepository;
    transaction<T>(operation: (repository: ControlRepository) => Promise<T>): Promise<T>;
    migrate(): Promise<void>;
}
export interface CapabilityWrite {
    actor: ControlActor;
    tenant: string | null;
    operation: 'create' | 'update';
    id?: string;
    body: unknown;
    requestId: string;
    requestIdentity: {
        method: string;
        path: string;
    };
}
