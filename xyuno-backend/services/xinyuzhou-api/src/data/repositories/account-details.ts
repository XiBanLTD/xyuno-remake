import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { accounts, emailAccounts } from '../schema/tables.js';
import { contactPhones } from '../schema/contact-phones.js';

export async function readAccountDetails(client: PoolClient, accountId: string) {
  const orm = drizzle({ client });
  // Email authentication is optional, including on databases with existing SK users.
  const { rows: [schema] } = await client.query<{ enabled: boolean }>(
    "SELECT to_regclass(format('%I.email_accounts', current_schema())) IS NOT NULL AS enabled"
  );
  const email = schema.enabled
    ? sql<string | null>`(SELECT ${emailAccounts.email} FROM ${emailAccounts} WHERE ${emailAccounts.account_id} = ${accounts.id})`
    : sql<null>`NULL::text`;
  const [row] = await orm.select({
    account_id: accounts.id, tenant_id: accounts.tenant_id, upstream_user_id: accounts.upstream_user_id,
    display: accounts.display, preferences: accounts.preferences, revision: accounts.revision,
    phone: contactPhones.phone, email,
  }).from(accounts).leftJoin(contactPhones, eq(contactPhones.account_id, accounts.id)).where(eq(accounts.id, accountId));
  if (!row) throw new Error('Authenticated or scoped account is missing');
  return row;
}
