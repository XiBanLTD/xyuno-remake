export interface LegacySourceRow {
    state: string;
    revision: unknown;
}
export interface LegacySourceRepository {
    find(tokenHash: string): LegacySourceRow | undefined;
    freeze(tokenHash: string): void;
}
export interface LegacySourceUnit {
    transaction<T>(run: (repository: LegacySourceRepository) => T): T;
    close(): void;
}
