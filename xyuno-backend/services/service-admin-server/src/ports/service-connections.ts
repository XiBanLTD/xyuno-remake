import type { ConnectionAsset } from './connection-onboarding.js';
export type Direction = 'business-to-client' | 'client-to-business';
export interface Binding {
  node_id: string;
  role: 'caller' | 'receiver';
  certificate_ref: string;
  certificate?: {
    issuer: string;
    serial: string;
    fingerprint256: string;
    not_before: string;
    not_after: string;
    revoked: boolean;
  };
  trust_ref: string;
  credential_ref: string;
}
import type { ServiceApiRule } from '@xinyuzhou/service-rules/service-apis';
export interface Profile {
  environment: string;
  direction: Direction;
  profile_id: string;
  label: string;
  endpoint_refs: string[];
  timeout_profile_ref: string;
  bindings: Binding[];
  client_names?: Record<string, string>;
  endpoints?: ConfiguredEndpoint[];
  /** Every catalogued API of the direction with whether it is allowed; absent for connections never authorized. */
  api_authorization?: { rules: ServiceApiRule[] };
}
export interface ConfiguredEndpoint {
  ref: string;
  node_id: string;
  address: string;
  port: number;
  servername: string;
  candidate_port?: number;
  fingerprint?: string;
  connect_timeout_ms?: number;
  request_timeout_ms?: number;
}
export interface ScopedRef {
  ref: string;
  environment: string;
  direction: Direction;
}
export interface EndpointAsset extends ScopedRef {
  candidate_port?: number;
  label?: string;
  node_id?: string;
  address?: string;
  port?: number;
  servername?: string;
}
export interface ConnectionAssets {
  endpoints: EndpointAsset[];
  timeouts: ScopedRef[];
  bindings: (Binding & { environment: string; direction: Direction })[];
}
export interface AdminBindingSelection {
  environment: string;
  direction: Direction;
  certificate_ref: string;
  trust_ref: string;
  credential_ref: string;
}
export interface Catalog {
  nodes: { node_id: string; environment: string; fingerprint256: string; label?: string }[];
  profiles: Profile[];
  assets?: ConnectionAssets;
}
export interface Revision {
  revision: number;
  profile_id: string;
  profile: Profile;
  digest: string;
  source_revision: number | null;
  reason: string;
  created_at: string;
  created_by: string;
}
export type Action = 'check' | 'prepare' | 'activate' | 'reconcile' | 'discard-prepared';
export interface Command {
  profile?: Profile;
  command_id: string;
  action: Action;
  operation_id: string;
  connection_id: string;
  epoch: number;
  node_id: string;
  environment: string;
  direction: Direction;
  revision: number;
  digest: string;
  profile_id: string;
  expected_revision: number | null;
  expected_digest: string | null;
  mode: 'candidate' | 'live';
}
export interface Report {
  command_id: string;
  outcome: 'ok' | 'failed' | 'unknown';
  observed_revision: number | null;
  observed_digest: string | null;
  sequence: number;
  generation: string;
}
export interface Target {
  node_id: string;
  role: Binding['role'];
  expected_revision: number | null;
  expected_digest: string | null;
  observed_revision: number | null;
  observed_digest: string | null;
  generation: string | null;
  reported_at: string | null;
  sequence: number;
  command: Command;
  dispatched: boolean;
  dispatched_at: string | null;
  report: Report | null;
  prepared: boolean;
  loaded: boolean;
  verified: boolean;
}
export interface Operation {
  operation_id: string;
  test_id?: string;
  kind: 'test' | 'activation' | 'restoration';
  revision: number;
  epoch: number;
  version: number;
  status:
    | 'discarding'
    | 'checking'
    | 'passed'
    | 'failed'
    | 'preparing'
    | 'activating'
    | 'verifying'
    | 'unknown'
    | 'partial'
    | 'converged'
    | 'superseded';
  nodes: Target[];
  created_by: string;
  authorized_by: string;
  created_at: string;
  test_expires_at: string | null;
  activation_started: boolean;
  valid_until: string | null;
}
export interface Connection {
  id: string;
  name: string;
  description: string;
  environment: string;
  direction: Direction;
  control_version: number;
  desired_revision: number | null;
  last_converged_revision: number | null;
  active_operation_id: string | null;
  next_revision: number;
  epoch: number;
  revisions: Revision[];
  operations: Operation[];
  audit: {
    actor: string;
    action: string;
    at: string;
    reason: string;
    subject: string;
    request_key_digest?: string;
    status?: string;
    revision?: number;
    observed_revision?: number | null;
    node_id?: string;
  }[];
}
export interface SavedRequest {
  fingerprint: string;
  response: unknown;
}
/** Optional local development projection; authoritative choices remain in the database. */
export interface DirectAuthorizationSync {
  sync(environment: string): Promise<SavedAuthorization[]>;
}
export interface SavedAuthorization {
  environment: string;
  direction: Direction;
  revision: number;
  apis: string[];
  updated_by: string;
  updated_at: string;
}
export interface ConnectionTransaction {
  authorizations(environment: string): Promise<SavedAuthorization[]>;
  /** Saves when the stored revision equals `revision` (0 for a direction never saved); undefined when another change won. */
  saveAuthorization(environment: string, direction: Direction, apis: string[], revision: number, actor: string): Promise<SavedAuthorization | undefined>;
  assets(kind?: ConnectionAsset['kind']): Promise<ConnectionAsset[]>;
  /** Newest first by (created_at, id), strictly after the asset `cursor` of the same kind when given; the caller has checked that it exists. */
  assetPage(kind: ConnectionAsset['kind'], cursor: string | null, limit: number): Promise<ConnectionAsset[]>;
  asset(id: string): Promise<ConnectionAsset | undefined>;
  saveAsset(asset: ConnectionAsset): Promise<void>;
  completeRequest(actor: string, environment: string, kind: string, key: string, value: SavedRequest): Promise<void>;
  online(nodes: string[]): Promise<string[]>;
  agent(node: string): Promise<{seen_at: string; control_fingerprint256: string | null} | undefined>;
  heartbeat(node: string, controlFingerprint?: string): Promise<void>;
  environment(id: string): Promise<Connection[]>;
  denied(actor: string, method: string): Promise<void>;
  get(id: string): Promise<Connection | undefined>;
  save(connection: Connection): Promise<void>;
  request(actor: string, environment: string, kind: string, key: string): Promise<SavedRequest | undefined>;
  record(actor: string, environment: string, kind: string, key: string, value: SavedRequest): Promise<void>;
  authorized(actor: string): Promise<boolean>;
}
export interface ConnectionRepository {
  list(): Promise<Connection[]>;
  transaction<T>(fn: (tx: ConnectionTransaction) => Promise<T>): Promise<T>;
}
