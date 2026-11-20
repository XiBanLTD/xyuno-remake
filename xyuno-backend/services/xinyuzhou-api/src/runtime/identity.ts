import type { Database } from '../data/database.js';
import { PgIdentityUnitOfWork } from '../data/repositories/identity.js';
import { HttpIdentityGateway } from '../infrastructure/auth/identity-gateway.js';
import { IdentityService } from '../business/auth/identity.js';
import { IdentityController } from '../api/auth/identity.js';
export function createIdentity(database: Database, upstream: string) { return new IdentityController(new IdentityService(new PgIdentityUnitOfWork(database), new HttpIdentityGateway(upstream))); }
