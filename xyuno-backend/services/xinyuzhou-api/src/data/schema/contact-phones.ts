import { sql } from 'drizzle-orm';
import { check, pgTable, text } from 'drizzle-orm/pg-core';
import { accounts } from './tables.js';

export const contactPhones = pgTable('account_contact_phones', {
  account_id: text().primaryKey().references(() => accounts.id, { onDelete: 'cascade' }),
  phone: text().notNull(),
}, t => [check('account_contact_phones_phone_check', sql`${t.phone} ~ '^[+]?[0-9]{7,15}$'`)]);
