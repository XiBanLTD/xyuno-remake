export interface ImagePrincipal { user: string; scopes: string[] }
export interface RoleImageRow { id: string; device_id: string; object_key: string; status: string; size: number; width: number; height: number; created_at: number }
export interface RoleImageRepository {
    ready(owner: string): Promise<RoleImageRow[]>;
    transaction<T>(run: (store: {
        existing(owner: string, id: string): Promise<RoleImageRow | undefined>;
        count(owner: string): Promise<number>;
        insert(row: RoleImageRow): Promise<void>;
    }) => Promise<T>): Promise<T>;
    finish(owner: string, id: string): Promise<void>;
}
export interface RoleImageStorage {
    put(key: string, bytes: Uint8Array): Promise<void>;
    sign(key: string): Promise<string>;
}
export interface RoleImageNormalizer { normalize(encoded: unknown): Promise<{ bytes: Uint8Array; width: number; height: number }> }
