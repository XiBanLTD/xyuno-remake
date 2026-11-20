import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgResourcesRepository } from '../data/repositories/resources.js';
import { contextHistory as readHistory, inspectHistory as scanHistory, HISTORY_BATCH } from '../business/context/diagnostics.js';
import type { Conversation } from '../business/ports/conversations.js';
import type { AssembleInput } from '../business/ports/context.js';
import { assemble } from '../api/context/legacy.js';
import { legacyAsync } from '../api/failures.js';
import { ruleResult } from '../api/conversations/legacy-errors.js';
export { HISTORY_BATCH };
export function contextHistory(connection: Database | PoolClient, conversation: {
    id: string;
}, summary: {
    covered_through_seq: number;
} | null | undefined, before?: number) { return legacyAsync(() => readHistory(new PgResourcesRepository(connection), conversation, summary, before)); }
export function inspectHistory(connection: Database | PoolClient, data: AssembleInput & {
    conversation: Conversation;
}) { return legacyAsync(() => scanHistory(new PgResourcesRepository(connection), { assemble: input => ruleResult(() => assemble(input)) }, data)); }
