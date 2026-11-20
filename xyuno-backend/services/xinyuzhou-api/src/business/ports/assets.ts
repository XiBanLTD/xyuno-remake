import type { ImageContent } from '../assets/images.js';
export interface AssetAccount {
    id: string;
    credential?: string;
}
export interface AssetInfo {
    id: string;
    width: number;
    height: number;
    bytes: number;
}
export interface AssetRow extends AssetInfo, Record<string, unknown> {
    account_id: string;
    object_key: string;
    status: 'pending' | 'ready' | 'deleting' | 'deleted';
    updated_at: Date;
}
export interface AssetReferences {
    publication?: boolean;
    additionalIds?: string[];
    preserve?: boolean;
}
export interface AssetStorage {
    legacyHost?: string;
    put(key: string, data: Buffer): Promise<unknown>;
    sign(key: string): string | Promise<string>;
    read?(key: string): Promise<Buffer>;
    delete(key: string): Promise<unknown>;
}
export interface NormalizedImage {
    data: Buffer;
    width: number;
    height: number;
}
export interface AssetImageNormalizer {
    normalize(encoded: unknown): Promise<NormalizedImage>;
}
export interface LegacyImageReader {
    read(account: AssetAccount, id: string, host: string | undefined): Promise<string>;
}
export interface AssetRepository {
    ownerInTenant(id:string,tenant:string):Promise<boolean>;
    privateAccess(id: string, accountId: string): Promise<{
        rows: AssetRow[];
    }>;
    clearReferences(accountId: string, kind: string, resource: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockReady(id: string): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    grant(id: string, accountId: string, kind: string, resource: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    readable(id: string, accountId: string): Promise<{
        rows: AssetRow[];
    }>;
    mapped(accountId: string, legacyId: unknown): Promise<{
        rows: AssetRow[];
    }>;
    count(accountId: string): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    create(id: string, accountId: string, key: string, width: number, height: number, bytes: number): Promise<{
        rows: AssetRow[];
    }>;
    status(id: string): Promise<{
        rows: {
            status: string;
        }[];
    }>;
    ready(id: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    mapLegacy(accountId: string, legacyId: unknown, id: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    expirePending(id: string, accountId: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeUpload(accountId: string, id: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    referenceCount(id: string): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    deleting(id: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    collectionCandidates(): Promise<{
        rows: AssetRow[];
    }>;
    referencesExist(id: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    markCollecting(id: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
    deleted(id: string): Promise<{
        rows: Record<string, unknown>[];
    }>;
}
export interface AssetScope {
    repository: AssetRepository;
    enforce(account: AssetAccount): Promise<unknown>;
}
export interface AssetUnitOfWork {
    repository: AssetRepository;
    mutate<T>(account: AssetAccount, key: string, request: unknown, run: (scope: AssetScope) => Promise<T>): Promise<T>;
    transaction<T>(run: (scope: AssetScope) => Promise<T>): Promise<T>;
}
export type AssetContent = ImageContent | null | undefined;
export interface ImageMetadata {
    format?: string;
    pages?: number;
    width: number;
    height: number;
    pageHeight?: number;
    delay?: number[];
}
export interface ImageDecoder {
    inspect(bytes: Buffer): Promise<{
        metadata: ImageMetadata;
        encode(animated: boolean): Promise<NormalizedImage>;
    }>;
}
