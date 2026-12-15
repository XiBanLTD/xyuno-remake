import type {Pool, PoolClient} from 'pg';
import type {AppliedRelease, ModelTarget, SnapshotStore} from '../business/ports/model-sync.js';

function tableName(schema: string) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw Error('Invalid model schema');
    return `"${schema}".client_model_snapshots`;
}

export async function installModelPriceBindings(pool: Pick<PoolClient, 'query'>, schema: string) {
    const table = tableName(schema);
    const billing = schema === 'webapp2' ? 'billing' : `${schema.slice(0, 54)}_billing`;
    const exists = (await pool.query('SELECT to_regprocedure($1) AS fn, to_regclass($2) AS tbl', [`${billing}.sync_model_prices()`, `${schema}.client_model_snapshots`])).rows[0];
    if (exists?.fn && exists?.tbl) {
        await pool.query(`CREATE OR REPLACE TRIGGER sync_model_prices AFTER INSERT OR UPDATE ON ${table}
            FOR EACH ROW EXECUTE FUNCTION "${billing}".sync_model_prices();
            UPDATE ${table} SET payload=payload`);
    }
}

export async function snapshotStore(pool: Pool, schema: string, target: ModelTarget): Promise<SnapshotStore> {
    const table = tableName(schema);
    const key = [target.tenant_id, target.node_id];
    await pool.query(`CREATE TABLE IF NOT EXISTS ${table} (
        tenant_id text NOT NULL, node_id text NOT NULL, sequence bigint NOT NULL,
        digest text NOT NULL, payload text NOT NULL, acked boolean NOT NULL DEFAULT false,
        applied_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,node_id))`);
    await pool.query(`ALTER TABLE ${table}
        ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
        ADD COLUMN IF NOT EXISTS target_sequence bigint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS target_digest text`);

    await installModelPriceBindings(pool, schema);

    async function current() {
        return (await pool.query<AppliedRelease>(`SELECT sequence::text,digest,payload,acked,
            target_sequence::text,target_digest FROM ${table}
            WHERE tenant_id=$1 AND node_id=$2`, key)).rows[0];
    }
    return {
        current,
        async invalidate() {
            await pool.query(`UPDATE ${table} SET acked=false,lease_expires_at=NULL
                WHERE tenant_id=$1 AND node_id=$2`, key);
        },
        async observe(event) {
            // The placeholder makes observing a first release atomic with all later observations.
            // NULL records a conflict permanently for that sequence; only a higher sequence clears it.
            await pool.query(`INSERT INTO ${table} AS active
                (tenant_id,node_id,sequence,digest,payload,target_sequence,target_digest)
                VALUES($1,$2,0,'','',$3,$4)
                ON CONFLICT(tenant_id,node_id) DO UPDATE SET
                    target_sequence=$3,
                    target_digest=CASE WHEN active.target_sequence=$3 THEN NULL ELSE $4 END,
                    lease_expires_at=NULL,acked=false
                WHERE active.target_sequence<$3
                    OR (active.target_sequence=$3 AND active.target_digest IS DISTINCT FROM $4)`,
            [...key, event.sequence, event.digest]);
        },
        async activate(event, payload) {
            const result = await pool.query(`INSERT INTO ${table} AS active
                (tenant_id,node_id,sequence,digest,payload,target_sequence,target_digest)
                VALUES($1,$2,$3,$4,$5,$3,$4)
                ON CONFLICT(tenant_id,node_id) DO UPDATE SET
                    sequence=excluded.sequence,digest=excluded.digest,payload=excluded.payload,
                    acked=false,lease_expires_at=NULL,applied_at=now()
                WHERE active.sequence<excluded.sequence
                    AND active.target_sequence=excluded.sequence AND active.target_digest=excluded.digest`,
            [...key, event.sequence, event.digest, payload]);
            if (result.rowCount === 1) return undefined;
            const row = await current();
            if (!row) throw Error('Missing current model snapshot');
            return row;
        },
        async confirm(event, lease, payload) {
            // A newer observation, conflict, or changed durable bytes fences out a late ACK.
            const result = await pool.query(`UPDATE ${table} SET acked=true,
                    lease_expires_at=GREATEST(
                        CASE WHEN lease_expires_at<=now()+interval '30 seconds' THEN lease_expires_at END,
                        $5::timestamptz)
                WHERE tenant_id=$1 AND node_id=$2 AND sequence=$3 AND digest=$4
                    AND target_sequence=$3 AND target_digest=$4 AND payload=$6
                    AND $5::timestamptz>now() AND $5::timestamptz<=now()+interval '30 seconds'`,
            [...key, event.sequence, event.digest, lease, payload]);
            if (result.rowCount !== 1) throw Error('Model snapshot authorization changed before confirmation');
        }
    };
}

export async function readAuthorizedModelSnapshot(pool: Pick<PoolClient, 'query'>, schema: string, target: ModelTarget) {
    return (await pool.query<AppliedRelease>(`SELECT sequence::text,digest,payload,acked,
        target_sequence::text,target_digest FROM ${tableName(schema)}
        WHERE tenant_id=$1 AND node_id=$2 AND acked
            AND lease_expires_at>now() AND lease_expires_at<=now()+interval '30 seconds'
            AND target_sequence=sequence AND target_digest=digest`,
    [target.tenant_id, target.node_id])).rows[0];
}
