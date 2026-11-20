import type { Database } from '../data/database.js';
import { PgApplicationRepository } from '../data/repositories/application.js';
import type { ApplicationPorts } from '../business/ports/application.js';
import { ApplicationService } from '../business/application/service.js';
import { ApplicationController } from '../api/application/controller.js';
import { recordAction, updateActionById } from './admin-control.js';
export function createApplicationController(db: Database, billingSchema: string, ports: Omit<ApplicationPorts, 'repository' | 'auditStart' | 'auditFinish'>) { return new ApplicationController(new ApplicationService({ ...ports, repository: new PgApplicationRepository(db, billingSchema), auditStart: details => db.transaction(client => recordAction(client, details)), auditFinish: (id, status, result, error) => db.transaction(client => updateActionById(client, id, status, result, error)) })); }
