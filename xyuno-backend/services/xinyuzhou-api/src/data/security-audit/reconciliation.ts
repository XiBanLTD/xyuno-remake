import type { PoolClient } from "pg";
import type { AuditRecord } from "../../business/ports/security-audit.js";

function providerIdentity(record: AuditRecord) {
    const {provider, provider_region: region, provider_request_id: requestId} = record.raw;
    const identity = [provider, region, record.provider_account_id, record.service_code, requestId];
    if (requestId !== record.detection_request_id || !identity.every(value =>
        typeof value === "string" && value.trim().length > 0)) return null;
    return identity;
}

// Lock before the row is inserted; reconcile after this write using the same transaction.
export async function reconcileActiveAudit(client: PoolClient, record: AuditRecord) {
    const identity = providerIdentity(record);
    if (!identity) return;
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify(identity)]);
    return async () => {
        await client.query(`
            WITH candidates AS (
              SELECT id, tenant_id, account_id, raw->>'related_account_id' related_account_id
              FROM business_archive.security_audit_records
              WHERE raw->>'provider'=$1 AND raw->>'provider_region'=$2 AND provider_account_id=$3
                AND service_code=$4 AND detection_request_id=$5 AND raw->>'provider_request_id'=$5
                AND raw->>'source' IS DISTINCT FROM 'provider_history'
            ), match AS (
              SELECT id, tenant_id, coalesce(account_id, related_account_id) account_id FROM candidates
              WHERE (SELECT count(*) FROM candidates)=1
            )
            UPDATE business_archive.security_audit_records AS history SET reconciled_to=(
                SELECT match.id FROM match
                WHERE (history.tenant_id IS NULL OR history.tenant_id=match.tenant_id)
                  AND (history.account_id IS NULL OR history.account_id=match.account_id)
            )
            WHERE history.raw->>'provider'=$1 AND history.raw->>'provider_region'=$2 AND history.provider_account_id=$3
                AND history.service_code=$4 AND history.detection_request_id=$5 AND history.raw->>'provider_request_id'=$5
                AND history.raw->>'source'='provider_history'`, identity);
    };
}
