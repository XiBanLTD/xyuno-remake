import type { Database } from '../database.js';
import type { IngestSettings, IngestSettingsStore } from '../../business/ports/ingest-settings.js';
const columns = 'stats_interval_minutes,revision,updated_by,updated_at::text AS updated_at';
export class PgIngestSettingsStore implements IngestSettingsStore {
    constructor(private readonly db: Database) {}
    async read() {
        const { rows: [row] } = await this.db.query<IngestSettings>(`SELECT ${columns} FROM business_archive.ingest_settings WHERE singleton`);
        return row;
    }
    change(minutes: number, revision: number, actor: string) {
        return this.db.transaction(async client => {
            const { rows: [row] } = await client.query<IngestSettings>(`UPDATE business_archive.ingest_settings
                SET stats_interval_minutes=$1,revision=revision+1,updated_by=$3,updated_at=clock_timestamp()
                WHERE singleton AND revision=$2 RETURNING ${columns}`, [minutes, revision, actor]);
            if (row) await client.query(`INSERT INTO business_archive.ingest_settings_revisions(revision,stats_interval_minutes,actor_id)
                VALUES($1,$2,$3)`, [row.revision, minutes, actor]);
            return row;
        });
    }
}
