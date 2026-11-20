export interface StoredMutation { fingerprint: string; result: unknown }
export interface IdempotencyRepository {
  lockAccount(accountId: string): Promise<void>;
  find(accountId: string, key: string): Promise<StoredMutation | undefined>;
  save(accountId: string, key: string, fingerprint: string, result: unknown): Promise<void>;
}
/** All operations in the callback must use repositories bound to this scope. */
export interface MutationScope {
  idempotency: IdempotencyRepository;
  perform(): Promise<unknown>;
}
export interface MutationUnitOfWork {
  run<T>(operation: (scope: MutationScope) => Promise<T>): Promise<T>;
}
