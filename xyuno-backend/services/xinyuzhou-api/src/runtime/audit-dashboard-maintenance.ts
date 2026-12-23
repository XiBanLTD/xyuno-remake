import {pathToFileURL} from 'node:url';
import {Database} from '../data/database.js';
import {assertCaseSchema} from '../data/cases/migrations.js';
import {PgDashboardIndexStore} from '../data/security-audit/dashboard-index-store.js';
import {PgDashboardMaintenanceStore} from '../data/security-audit/dashboard-maintenance-store.js';
import {PgDashboardRollupStore} from '../data/security-audit/dashboard-rollup-store.js';
import {DashboardOfflineBackfill, OfflineBackfillInterrupted, type OfflineBackfillOptions} from '../business/security-audit/dashboard-offline-backfill.js';
import {DashboardRollup} from '../business/security-audit/dashboard-rollup.js';
export type AuditDashboardCommand = 'backfill' | 'status';
/** Exit code after SIGINT or SIGTERM (128 + 2), the same for both signals. */
export const INTERRUPTED_EXIT_CODE = 130;
export interface AuditDashboardRun extends Pick<OfflineBackfillOptions, 'chunk' | 'batchSize' | 'progressEvery'> {
  log: (line: Record<string, unknown>) => void;
  /** Becomes the name of the signal that asked the command to stop. */
  stopSignal?: () => NodeJS.Signals | undefined;
}
/**
 * Offline backfill of the audit dashboard projection (requirement 14). Checks the schema and the projector versions before writing,
 * then projects and builds the hourly pre-aggregation without a rate limit. Returns the process exit code: 0, or 130 after a stop.
 * Errors (schema or version mismatch, database failure, projection failure) propagate; nothing is written before the checks pass.
 */
export async function runAuditDashboardMaintenance(connection: string, command: AuditDashboardCommand, run: AuditDashboardRun): Promise<number> {
  const db = new Database({connectionString: connection, max: 2}, 'public', 'audit-dashboard-maintenance');
  try {
    await assertCaseSchema(db);
    const rollup = new DashboardRollup(new PgDashboardRollupStore(db));
    const backfill = new DashboardOfflineBackfill(new PgDashboardIndexStore(db), new PgDashboardMaintenanceStore(db), rollup, {
      log: run.log, chunk: run.chunk, batchSize: run.batchSize, progressEvery: run.progressEvery,
      stopped: () => run.stopSignal?.() !== undefined,
    });
    if (command === 'status') {
      run.log({event: 'audit_dashboard_status', ...await backfill.status()});
      return 0;
    }
    try {
      await backfill.run();
      return 0;
    } catch (error) {
      if (!(error instanceof OfflineBackfillInterrupted)) throw error;
      const {cursor_time, cursor_id, covered_from, projector_version, backfill_target} = await backfill.status();
      run.log({
        event: 'audit_dashboard_backfill_interrupted', signal: run.stopSignal?.(), ...error.totals,
        projector_version, backfill_target, cursor_time, cursor_id, covered_from,
      });
      return INTERRUPTED_EXIT_CODE;
    }
  } finally {
    await db.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const connection = process.env.BUSINESS_ADMIN_DATABASE_URL;
  const command = process.argv[2];
  if (!connection) throw Error('BUSINESS_ADMIN_DATABASE_URL is required');
  if ((command !== 'backfill' && command !== 'status') || process.argv.length !== 3) throw Error('Usage: audit-dashboard <backfill|status>');
  let signal: NodeJS.Signals | undefined;
  const stop = (received: NodeJS.Signals) => { signal ??= received; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    process.exitCode = await runAuditDashboardMaintenance(connection, command, {log: line => console.log(JSON.stringify(line)), stopSignal: () => signal});
  } catch (error) {
    console.error(JSON.stringify({event: 'audit_dashboard_maintenance_failed', command, message: error instanceof Error ? error.message : String(error)}));
    process.exitCode = 1;
  }
}
