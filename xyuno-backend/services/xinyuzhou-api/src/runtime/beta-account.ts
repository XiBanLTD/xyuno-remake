import type { PoolClient } from 'pg';
import { PgEmailRepository } from '../data/repositories/email.js';
import { claimXiaohongshu } from '../business/auth/beta-account.js';
import { legacyAsync } from '../api/failures.js';
export const claimRegistrationIdentity = (client: PoolClient, value: string) => legacyAsync(() => claimXiaohongshu(new PgEmailRepository(client), value));
