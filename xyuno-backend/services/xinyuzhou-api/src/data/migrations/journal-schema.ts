import {sql} from 'drizzle-orm';
import {check,integer,pgTable,primaryKey,text,timestamp} from 'drizzle-orm/pg-core';
/** Infrastructure metadata, separate from the 85 unchanged legacy business tables.
 * The runner owns this table in each physical business/billing schema, not schema push.
 */
export const schemaMigrations=pgTable('__xyuno_migrations',{
 component:text().notNull(),
 version:integer().notNull(),
 checksum:text().notNull(),
 mode:text().$type<'installed'|'adopted'>().notNull(),
 applied_at:timestamp({withTimezone:true,mode:'date'}).defaultNow().notNull(),
},t=>[
 primaryKey({columns:[t.component,t.version]}),
 check('__xyuno_migrations_version_check',sql`${t.version}>0`),
 check('__xyuno_migrations_mode_check',sql`${t.mode} IN ('installed','adopted')`),
]);
