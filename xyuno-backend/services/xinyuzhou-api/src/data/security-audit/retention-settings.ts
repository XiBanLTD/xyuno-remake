import type { Database } from '../database.js';
import type { RetentionSettings, RetentionSettingsChange, RetentionSettingsStore } from '../../business/ports/security-audit-retention-settings.js';
const columns = 'audit_days,moderation_request_days,revision,updated_by,updated_at::text AS updated_at';
/** Always runs on the primary business database, also while the audit source is the local rehearsal dataset. */
export class PgRetentionSettingsStore implements RetentionSettingsStore {
    constructor(private readonly db: Database) {}
    async initialize(defaults: { auditDays: number; moderationRequestDays: number }) {
        await this.db.transaction(async client => {
            const { rows: [row] } = await client.query<RetentionSettings>(`UPDATE business_archive.security_audit_retention_settings
                SET audit_days=$1,moderation_request_days=$2,updated_by='system:initial',updated_at=clock_timestamp()
                WHERE singleton AND audit_days IS NULL RETURNING ${columns}`, [defaults.auditDays, defaults.moderationRequestDays]);
            if (row) await client.query(`INSERT INTO business_archive.security_audit_retention_revisions
                (revision,audit_days,moderation_request_days,actor_id) VALUES($1,$2,$3,'system:initial')`,
                [row.revision, row.audit_days, row.moderation_request_days]);
        });
    }
    async read() {
        const { rows: [row] } = await this.db.query<RetentionSettings>(`SELECT ${columns}
            FROM business_archive.security_audit_retention_settings WHERE singleton AND audit_days IS NOT NULL`);
        return row;
    }
    change(input: RetentionSettingsChange, actor: string) {
        return this.db.transaction(async client => {
            const { rows: [current] } = await client.query<RetentionSettings>(`SELECT ${columns}
                FROM business_archive.security_audit_retention_settings WHERE singleton FOR UPDATE`);
            if (current.revision !== input.revision) return undefined;
            const { rows: [row] } = await client.query<RetentionSettings>(`UPDATE business_archive.security_audit_retention_settings
                SET audit_days=$1,moderation_request_days=$2,revision=revision+1,updated_by=$3,updated_at=clock_timestamp()
                WHERE singleton RETURNING ${columns}`, [input.audit_days, input.moderation_request_days, actor]);
            await client.query(`INSERT INTO business_archive.security_audit_retention_revisions
                (revision,audit_days,moderation_request_days,previous_audit_days,previous_moderation_request_days,actor_id)
                VALUES($1,$2,$3,$4,$5,$6)`, [row.revision, row.audit_days, row.moderation_request_days,
                current.audit_days, current.moderation_request_days, actor]);
            return row;
        });
    }
}
