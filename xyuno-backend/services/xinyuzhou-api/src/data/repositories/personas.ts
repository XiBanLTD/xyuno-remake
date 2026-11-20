import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import type { PersonaRepository, Persona, NewPersona } from '../../business/ports/personas.js';
import { personas, personaAssetReferences } from '../schema/personas.js';
const personaFields = { id: personas.id, account_id: personas.account_id, name: personas.name, description: personas.description, revision: personas.revision, updated_at: personas.updated_at, avatar_asset_id: personas.avatar_asset_id, client_ref: personas.client_ref };
export class PgPersonasRepository implements PersonaRepository {
  private readonly orm;
  constructor(client: PoolClient) { this.orm = drizzle({ client }); }
  list(accountId: string, cursor: string, limit: number): Promise<Persona[]> {
    return this.orm.select(personaFields).from(personas).where(and(eq(personas.account_id, accountId), gt(personas.id, cursor)))
      .orderBy(asc(personas.id)).limit(limit);
  }
  async findOwned(accountId: string, id: string, lock: boolean) {
    const query = this.orm.select(personaFields).from(personas).where(and(eq(personas.id, id), eq(personas.account_id, accountId)));
    return (await (lock ? query.for('update') : query))[0];
  }
  async create(input: NewPersona): Promise<Persona> {
    const [row] = await this.orm.insert(personas).values(input).returning(personaFields);
    if (!row) throw new Error('Persona INSERT returned no row');
    return row;
  }
  async update(id: string, input: Pick<Persona, 'name' | 'description' | 'avatar_asset_id'>): Promise<Persona> {
    const [row] = await this.orm.update(personas).set({ ...input, revision: sql`${personas.revision} + 1`, updated_at: sql`now()` })
      .where(eq(personas.id, id)).returning(personaFields);
    if (!row) throw new Error('Persona UPDATE returned no row');
    return row;
  }
  async removeReferences(accountId: string, id: string): Promise<void> {
    await this.orm.delete(personaAssetReferences).where(and(eq(personaAssetReferences.account_id, accountId),
      eq(personaAssetReferences.kind, 'persona'), eq(personaAssetReferences.resource_id, id)));
  }
  async remove(id: string): Promise<void> { await this.orm.delete(personas).where(eq(personas.id, id)); }
}
