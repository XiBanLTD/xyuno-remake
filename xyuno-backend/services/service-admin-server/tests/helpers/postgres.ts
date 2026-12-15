import { mkdtempSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
export function temporaryPostgres() {
    const bin = process.env.XINYUZHOU_TEST_PG_BIN;
    if (!bin)
        throw Error('XINYUZHOU_TEST_PG_BIN must point to local PostgreSQL binaries');
    // A development host may exhaust its macOS shared-memory segment allowance.
    // Use a fresh database on an explicitly selected local test cluster in that case.
    const socket = process.env.XINYUZHOU_TEST_PG_SOCKET;
    const loopback = process.env.XINYUZHOU_TEST_PG_LOOPBACK === '1';
    if (socket || loopback) {
        if (socket && !socket.startsWith('/')) throw Error('A local PostgreSQL socket directory is required');
        const host = loopback ? '127.0.0.1' : socket!;
        const user = loopback ? userInfo().username : 'postgres';
        const database = 'xyuno_test_' + randomUUID().replaceAll('-', '');
        const args = ['-h', host, '-p', '5432', '-U', user, database];
        execFileSync(join(bin, 'createdb'), args);
        return { config: { host, port: 5432, user, database },
            close() { execFileSync(join(bin, 'dropdb'), args); } };
    }
    const root = mkdtempSync(join(tmpdir(), 'xyuno-platform-test-'));
    chmodSync(root, 0o700);
    const data = join(root, 'data');
    const run = (name: string, args: string[]) => execFileSync(join(bin, name), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    let started = false;
    try {
        run('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-locale', '-E', 'UTF8']);
        run('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-o', `-h '' -k ${root} -p 5432 -c fsync=off`, '-w', 'start']);
        started = true;
    }
    catch (error) {
        rmSync(root, { recursive: true, force: true });
        throw error;
    }
    return { config: { host: root, port: 5432, user: 'postgres', database: 'postgres' }, close() { if (started) {
            run('pg_ctl', ['-D', data, '-w', '-m', 'immediate', 'stop']);
            started = false;
        } rmSync(root, { recursive: true, force: true }); } };
}
