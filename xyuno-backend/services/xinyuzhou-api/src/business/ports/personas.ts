export interface Persona {
  id: string; account_id: string; name: string; description: string; revision: number;
  updated_at: Date; avatar_asset_id: string | null; client_ref: string | null;
}
export interface NewPersona {
  id: string; account_id: string; name: string; description: string;
  client_ref: string | null; avatar_asset_id: string | null;
}
export interface PersonaRepository {
  list(accountId: string, cursor: string, limit: number): Promise<Persona[]>;
  findOwned(accountId: string, id: string, lock: boolean): Promise<Persona | undefined>;
  create(input: NewPersona): Promise<Persona>;
  update(id: string, input: Pick<Persona, 'name' | 'description' | 'avatar_asset_id'>): Promise<Persona>;
  removeReferences(accountId: string, id: string): Promise<void>;
  remove(id: string): Promise<void>;
}
export interface PersonaAssets {
  requirePrivateAccess(assetId: string): Promise<void>;
  replaceReferences(personaId: string, assetIds: string[]): Promise<void>;
}
