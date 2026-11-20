import { boolean, pgTable, text } from 'drizzle-orm/pg-core';
import { accounts } from './tables.js';

export const accountManagement = pgTable('account_management', {
    account_id: text().primaryKey().references(() => accounts.id),
    is_beta: boolean().notNull().default(false),
    created_by_admin: boolean().notNull().default(false),
});
