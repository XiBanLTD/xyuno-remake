import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { userInfo } from 'node:os';

// Optional for local machines at their PostgreSQL shared-memory limit.
export async function localPilotDatabase() {
  const host = process.env.XYUNO_CASE_TEST_LOOPBACK === '1' ? '127.0.0.1' : '/tmp';
  const config = { host, port: 5432, user: userInfo().username, database: 'postgres' };
  const admin = new pg.Client(config);
  const database = 'xyuno_pilot_' + randomUUID().replaceAll('-', '');
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE ' + database + ' TEMPLATE template0');
  } catch (error) {
    await admin.end();
    throw error;
  }
  return {
    config: { ...config, database },
    async close() {
      try { await admin.query('DROP DATABASE ' + database); }
      finally { await admin.end(); }
    },
  };
}

