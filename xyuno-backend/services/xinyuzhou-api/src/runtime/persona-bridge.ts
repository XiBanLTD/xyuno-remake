import type { PoolClient } from 'pg';
import { PersonasService, PersonaError } from '../business/personas/service.js';
import { PgPersonasRepository } from '../data/repositories/personas.js';
import { BusinessError } from '../api/errors.js';
import type { PersonaAssets } from '../business/ports/personas.js';
// Transitional composition root: legacy asset operations stay on the SAME client.
export function personaService(client: PoolClient, assets: PersonaAssets) {
    return new PersonasService(new PgPersonasRepository(client), assets);
}
export async function personaResult<T>(operation: () => Promise<T>): Promise<T> {
    try {
        return await operation();
    }
    catch (error) {
        if (error instanceof PersonaError)
            throw new BusinessError(error.code === 'not_found' ? 404 : error.code === 'revision_conflict' ? 409 : 400, error.code, error.message, error.details);
        throw error;
    }
}
