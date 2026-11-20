import type { PoolClient } from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { DashboardPayload, DashboardSpec, DashboardSnapshots, RefreshSettings } from '../../business/ports/dashboard-snapshots.js';

const due = sql.raw(`(refreshed_at IS NULL OR refreshed_at <= now() - make_interval(mins => (SELECT interval_minutes FROM dashboard_refresh_settings)))
    AND (pinned OR last_read_at >= now() - interval '48 hours')`);

export class PgDashboardSnapshots implements DashboardSnapshots {
    private readonly orm;
    constructor(client: PoolClient) { this.orm = drizzle({client}); }
    async settings() {
        const {rows} = await this.orm.execute<RefreshSettings & Record<string,unknown>>(sql`SELECT interval_minutes,revision FROM dashboard_refresh_settings WHERE singleton`);
        return rows[0];
    }
    async changeSettings(minutes: number, revision: number) {
        const {rows} = await this.orm.execute<RefreshSettings & Record<string,unknown>>(sql`UPDATE dashboard_refresh_settings
            SET interval_minutes=${minutes}, revision=revision+1 WHERE singleton AND revision=${revision} RETURNING interval_minutes,revision`);
        return rows[0];
    }
    async read(spec: DashboardSpec) {
        const key = JSON.stringify(spec);
        const {rows} = await this.orm.execute<{payload: DashboardPayload | null; touch: boolean}>(sql`SELECT payload,
            NOT pinned AND last_read_at < now()-interval '30 minutes' AS touch FROM dashboard_read_snapshots WHERE spec=${key}::jsonb`);
        if (rows[0]?.touch) {
            await this.orm.execute(sql`UPDATE dashboard_read_snapshots SET last_read_at=now() WHERE spec IN
                (SELECT spec FROM dashboard_read_snapshots WHERE spec=${key}::jsonb FOR UPDATE SKIP LOCKED)`);
        }
        return rows[0]?.payload ?? null;
    }
    async lockCold(spec: DashboardSpec) {
        const key = JSON.stringify(spec);
        await this.orm.execute(sql`INSERT INTO dashboard_read_snapshots(spec) VALUES(${key}::jsonb) ON CONFLICT DO NOTHING`);
        const {rows} = await this.orm.execute<{payload: DashboardPayload | null}>(sql`SELECT payload FROM dashboard_read_snapshots WHERE spec=${key}::jsonb FOR UPDATE`);
        return rows[0].payload;
    }
    async save(spec: DashboardSpec, payload: DashboardPayload) {
        await this.orm.execute(sql`UPDATE dashboard_read_snapshots SET payload=${JSON.stringify(payload)}::jsonb,
            refreshed_at=${payload.refreshed_at}::timestamptz WHERE spec=${JSON.stringify(spec)}::jsonb`);
    }
    async dueSpecs() {
        await this.orm.execute(sql`DELETE FROM dashboard_read_snapshots WHERE NOT pinned AND last_read_at < now()-interval '48 hours'`);
        const {rows} = await this.orm.execute<{spec: DashboardSpec}>(sql`SELECT spec FROM dashboard_read_snapshots WHERE ${due} ORDER BY pinned DESC, refreshed_at NULLS FIRST`);
        return rows.map(row => row.spec);
    }
    async claimDue(spec: DashboardSpec) {
        const result = await this.orm.execute(sql`SELECT spec FROM dashboard_read_snapshots WHERE spec=${JSON.stringify(spec)}::jsonb AND ${due} FOR UPDATE SKIP LOCKED`);
        return result.rows.length > 0;
    }
}
