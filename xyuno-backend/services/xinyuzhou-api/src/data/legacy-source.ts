import { DatabaseSync } from 'node:sqlite';
import type { LegacySourceUnit, LegacySourceRepository, LegacySourceRow } from '../business/ports/legacy-source.js';
/** Native synchronous SQLite preserves the old freeze transaction and lock timing. */
export class SqliteLegacySourceUnit implements LegacySourceUnit {
    private readonly db: DatabaseSync;
    private readonly repository: LegacySourceRepository;
    constructor(file: string) {
        const db = this.db = new DatabaseSync(file);
        try {
            db.exec('PRAGMA busy_timeout=1000');
            const select = db.prepare('SELECT state,revision FROM workspaces WHERE owner_hash=?');
            db.exec('CREATE TABLE IF NOT EXISTS migrated_workspaces(owner_hash TEXT PRIMARY KEY)');
            const freeze = db.prepare('INSERT OR IGNORE INTO migrated_workspaces(owner_hash) VALUES(?)');
            this.repository = { find: tokenHash => select.get(tokenHash) as LegacySourceRow | undefined, freeze: tokenHash => { freeze.run(tokenHash); } };
        }
        catch (error) {
            db.close();
            throw error;
        }
    }
    transaction<T>(run: (repository: LegacySourceRepository) => T): T {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const value = run(this.repository);
            this.db.exec('COMMIT');
            return value;
        }
        catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }
    close() { this.db.close(); }
}
