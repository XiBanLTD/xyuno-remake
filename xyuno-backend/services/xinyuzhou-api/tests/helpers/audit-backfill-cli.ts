// Local-only helper for the dashboard benchmarks: runs the offline backfill command (src/runtime/audit-dashboard-maintenance.ts backfill) as a
// child process against a temporary database and times its phases from the outside. The command itself only logs progress every 50,000
// records and one summary line, so the end of the projection phase is detected by polling the projector state: completed version
// current and the queue empty, after which the command only builds the hourly pre-aggregation.
import {spawn} from 'node:child_process';
import pg from 'pg';
import {PROJECTOR_VERSION} from '../../src/data/security-audit/dashboard-index.js';
export interface PgTarget {host: string; port: number; database: string}
export interface BackfillCliRun {
  exitCode: number | null;
  /** Process start to exit, including the start-up of tsx and the schema check. */
  wallMs: number;
  /** Process start until the state was observed complete with an empty queue; null when the command never got there (interrupted). */
  projectionMs: number | null;
  /** From that moment until the process exit (the Rollup_Builder phase and the final log line). */
  rollupMs: number | null;
  /** When the stop signal was sent (ms after start) and how long the process needed to exit after it. */
  signalAtMs?: number;
  stopMs?: number;
  lines: Record<string, unknown>[];
}
export interface BackfillCliOptions {
  /** Send SIGINT once the progress line reports at least this many projected records. */
  interruptAtProjected?: number;
  pollMs?: number;
}
export function runBackfillCli(target: PgTarget, options: BackfillCliOptions = {}): Promise<BackfillCliRun> {
  const url = `postgresql://${target.host}:${target.port}/${target.database}`;
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/runtime/audit-dashboard-maintenance.ts', 'backfill'], {
      env: {...process.env, BUSINESS_ADMIN_DATABASE_URL: url}, stdio: ['ignore', 'pipe', 'inherit'],
    });
    const lines: Record<string, unknown>[] = [];
    let signalAt: number | undefined, projectionAt: number | undefined, buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const text = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!text.trim()) continue;
        const line = JSON.parse(text) as Record<string, unknown>;
        lines.push(line);
        if (options.interruptAtProjected !== undefined && signalAt === undefined && line.event === 'audit_dashboard_backfill_progress'
          && Number(line.projected) >= options.interruptAtProjected) {
          signalAt = performance.now();
          child.kill('SIGINT');
        }
      }
    });
    const poller = new pg.Client(target);
    let polling: NodeJS.Timeout | undefined, polled = Promise.resolve(), closed = false;
    const poll = () => {
      polled = polled.then(async () => {
        if (closed || projectionAt !== undefined) return;
        const {rows: [state]} = await poller.query<{done: boolean}>(
          `SELECT s.projector_version>=$1 AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_queue) AS done
           FROM business_archive.security_audit_dashboard_state s WHERE singleton`, [PROJECTOR_VERSION]);
        if (state.done && projectionAt === undefined) projectionAt = performance.now();
      }).catch(() => undefined);
    };
    poller.connect().then(() => { polling = setInterval(poll, options.pollMs ?? 250); }, reject);
    child.once('error', reject);
    child.once('close', async code => {
      const ended = performance.now();
      closed = true;
      if (polling) clearInterval(polling);
      await polled;
      await poller.end().catch(() => undefined);
      resolve({
        exitCode: code, wallMs: ended - started,
        projectionMs: projectionAt === undefined ? null : projectionAt - started,
        rollupMs: projectionAt === undefined ? null : ended - projectionAt,
        ...(signalAt === undefined ? {} : {signalAtMs: signalAt - started, stopMs: ended - signalAt}),
        lines,
      });
    });
  });
}
