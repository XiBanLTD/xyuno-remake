import type { GuardrailChange, GuardrailContext, GuardrailPoliciesStore, GuardrailScope, GuardrailSettings } from "../../business/ports/guardrail-policies.js";
import type { Database } from "../database.js";

const args = (scope: GuardrailContext) => [scope.tenant_id, scope.policy_ref, scope.channel, scope.scene];
const context = "tenant_id=$1 AND policy_ref=$2 AND channel=$3 AND scene=$4";
const scoped = context + " AND direction=$5";
export class PgGuardrailPolicies implements GuardrailPoliciesStore {
    constructor(private readonly db: Database) {}
    async current(scope: GuardrailContext) {
        return (await this.db.query<GuardrailChange>(
            `SELECT DISTINCT ON(direction) * FROM business_archive.guardrail_policy_changes WHERE ${context}
             ORDER BY direction,revision DESC`, args(scope))).rows;
    }
    async history(scope: GuardrailScope, limit = 100) {
        return (await this.db.query<GuardrailChange>(
            `SELECT * FROM business_archive.guardrail_policy_changes WHERE ${scoped} ORDER BY revision DESC LIMIT $6`,
            [...args(scope), scope.direction, limit])).rows;
    }
    save(scope: GuardrailScope, expected: number, update: GuardrailSettings | number, actor: string, reason: string) {
        return this.db.transaction(async client => {
            const key = [...args(scope), scope.direction];
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify(key)]);
            const current = (await client.query<{revision: number}>(
                `SELECT revision FROM business_archive.guardrail_policy_changes WHERE ${scoped} ORDER BY revision DESC LIMIT 1`, key)).rows[0];
            if ((current?.revision ?? 0) !== expected) return;
            const settings = typeof update === "number" ? (await client.query<GuardrailSettings>(
                `SELECT mode,timeout_ms,requests_per_minute FROM business_archive.guardrail_policy_changes WHERE ${scoped} AND revision=$6`,
                [...key, update])).rows[0] : update;
            if (!settings) return;
            return (await client.query<GuardrailChange>(`
                INSERT INTO business_archive.guardrail_policy_changes
                (tenant_id,policy_ref,channel,scene,direction,revision,mode,timeout_ms,requests_per_minute,actor_id,reason,rollback_revision)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
                [...key, expected + 1, settings.mode, settings.timeout_ms, settings.requests_per_minute, actor, reason, typeof update === "number" ? update : null])).rows[0];
        });
    }
    async reserve(scope: GuardrailScope, limit: number) {
        const result = await this.db.query(`
            INSERT INTO business_archive.guardrail_policy_rate AS rate(scope,minute,requests)
            VALUES($1,date_trunc('minute',statement_timestamp()),1)
            ON CONFLICT(scope) DO UPDATE SET minute=EXCLUDED.minute,
                requests=CASE WHEN rate.minute=EXCLUDED.minute THEN rate.requests+1 ELSE 1 END
            WHERE rate.minute<EXCLUDED.minute OR (rate.minute=EXCLUDED.minute AND rate.requests<$2)
            RETURNING scope`, [JSON.stringify([...args(scope), scope.direction]), limit]);
        return result.rowCount === 1;
    }
}
