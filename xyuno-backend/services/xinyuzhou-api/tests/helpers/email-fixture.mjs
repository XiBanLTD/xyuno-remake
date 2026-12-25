import { localPilotDatabase } from './local-pilot-database.mjs';
import assert from 'node:assert/strict';
import {temporaryPostgres} from './postgres.mjs';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Database } from '../../src/runtime/legacy-database.js';
import { EmailAuth } from '../../src/runtime/legacy-auth.js';
import { ProductService } from '../../src/runtime/product.js';
import { serviceCredential } from '../../src/infrastructure/inference/credentials.js';

export async function fixture(t) {
  const pg = process.env.XYUNO_PILOT_LOCAL_PG === '1' ? await localPilotDatabase() : temporaryPostgres();
  const postgres = pg.config;
  assert.ok(postgres, 'Explicit disposable PostgreSQL required');
  const schema = 'email_' + randomUUID().replaceAll('-', '');
  const db = new Database(postgres, schema), dir = mkdtempSync(join(tmpdir(), 'email-auth-'));
  await db.migrate();
  const product = new ProductService(db);
  await product.migrate();
  clearInterval(product.dashboardSampler);
  const credential = serviceCredential(join(dir, 'service.token'));
  const deliveries = [], allocations = new Map();
  let now = Date.now(), failMail = false, failAllocation = false, allocationGate;
  const config = { appId: 'pa_fixture', legalVersion: 'test-legal-v1', publicOrigin: 'http://127.0.0.1', now: () => now,
    mailer: async value => { if (failMail) throw Error('offline'); deliveries.push(value); return { requestId: 'fixture' }; },
    provision: async subject => {
      if (!allocations.has(subject)) { const n = randomBytes(12).toString('hex'); allocations.set(subject,
        { app_id: 'pa_fixture', device_id: 'dev_' + n, tenant_id: 'fixture', key_id: n, issued_sk: 'sk-' + n + '.' + randomBytes(32).toString('hex') }); }
      if (failAllocation) { failAllocation = false; throw Error('response lost after allocation'); }
      if (allocationGate) await allocationGate;
      return allocations.get(subject);
    } };
  const auth = new EmailAuth(db, credential, config); await auth.migrate();
  await db.query("INSERT INTO product_invite_policies(tenant_id,enabled,updated_by) VALUES ('fixture',true,'fixture-admin')");
  const { items: invites } = await auth.adminHandle({ actor: { role: 'superadmin', id: 'fixture-admin' },
    method: 'POST', path: '/admin/v1/product/registration-invites', body: { count: 100, policy_tenant_id: 'fixture' }, requestId: randomUUID() });
  const invitations = new Map();
  const invitationFor = email => {
    if (!invitations.has(email)) invitations.set(email, invites[invitations.size].code);
    return invitations.get(email);
  };
  const cleanup = [];
  t.after(async () => { for (const stop of cleanup.reverse()) await stop(); await db.query(`DROP SCHEMA "${schema}" CASCADE`); await db.query(`DROP SCHEMA IF EXISTS "${schema}_billing" CASCADE`); await product.events.close(); await db.close(); await pg.close(); rmSync(dir, { recursive: true }); });
  const body = (email, extra = {}) => ({ email, code: deliveries.findLast(m => m.email === email)?.code,
    password: 'secret-fixture-Password', invitation: invitationFor(email), consent: { terms: true, privacy: true, adult: true, version: 'test-legal-v1' }, ...extra });
  return { db, dir, schema, postgres, credential, config, auth, deliveries, allocations, body, cleanup, invites,
    advance: ms => { now += ms; }, failMail: v => { failMail = v; }, failAllocation: () => { failAllocation = true; },
    pauseAllocation: () => { let release; allocationGate = new Promise(r => { release = r; });
      return () => { allocationGate = null; release(); }; } };
}
