import type { PoolClient } from "pg";
import type { ModerationQuota, ModerationQuotaScope } from "../../business/ports/moderation-quota.js";
import type { Database } from "../database.js";

const quotas = "business_archive.moderation_provider_quotas";
const tickets = "business_archive.moderation_provider_tickets";

type Policy = {
  service_code: string;
  lane: ModerationQuotaScope["lane"];
  requests_per_second: number;
  concurrency: number;
  queue_capacity: number;
  blocked_until: Date | number;
};

export class PgModerationQuota implements ModerationQuota {
  constructor(private readonly db: Database) {}

  /** All admission and cooldown changes for an account/region serialize on the account rows. */
  private async transact<T>(scope: ModerationQuotaScope, run: (
    client: PoolClient, key: [string, string, string, string], policies: Policy[], now: Date,
  ) => Promise<T>) {
    const key = [scope.accountId, scope.region, scope.serviceCode, scope.lane] as const;
    return this.db.transaction(async client => {
      await client.query("SET LOCAL statement_timeout = '1000ms'");
      const {rows} = await client.query<Policy>(`
        SELECT service_code, lane, requests_per_second, concurrency, queue_capacity, blocked_until
        FROM ${quotas}
        WHERE provider_account_id=$1 AND region=$2 AND service_code IN ('*',$3)
        ORDER BY service_code, lane FOR UPDATE`, key.slice(0, 3));
      const {rows: [clock]} = await client.query<{now: Date}>("SELECT clock_timestamp() AS now");
      return run(client, [...key], rows, clock.now);
    });
  }

  claim(scope: ModerationQuotaScope, ticket: string, waitMs: number, signal: AbortSignal) {
    return this.transact(scope, async (client, key, policies, now) => {
      if (signal.aborted) return "timeout";
      const account = policies.find(row => row.service_code === "*" && row.lane === scope.lane);
      const service = policies.find(row => row.service_code === scope.serviceCode && row.lane === scope.lane);
      if (!account || !service) return "unconfigured";
      if (Number(account.blocked_until) > +now || Number(service.blocked_until) > +now) return "cooldown";

      await client.query(`
        DELETE FROM ${tickets} WHERE provider_account_id=$1 AND region=$2 AND expires_at<=$3
      `, [scope.accountId, scope.region, now]);
      const {rows: [usage]} = await client.query<{
        running: number; service_running: number; starts: number; service_starts: number;
        queued: number; service_queued: number; first: string | null; waiting: boolean;
      }>(`
        SELECT
          count(*) FILTER (WHERE active)::int AS running,
          count(*) FILTER (WHERE active AND service_code=$3)::int AS service_running,
          count(*) FILTER (WHERE admitted_at > $5::timestamptz - interval '1 second')::int AS starts,
          count(*) FILTER (WHERE admitted_at > $5::timestamptz - interval '1 second' AND service_code=$3)::int AS service_starts,
          count(*) FILTER (WHERE admitted_at IS NULL)::int AS queued,
          count(*) FILTER (WHERE admitted_at IS NULL AND service_code=$3)::int AS service_queued,
          (array_agg(ticket ORDER BY queued_at, ticket) FILTER (WHERE admitted_at IS NULL AND service_code=$3))[1] AS first,
          coalesce(bool_or(ticket=$6 AND admitted_at IS NULL),false) AS waiting
        FROM ${tickets}
        WHERE provider_account_id=$1 AND region=$2 AND lane=$4
      `, [...key, now, ticket]);
      if (usage.running < account.concurrency && usage.service_running < service.concurrency &&
          usage.starts < account.requests_per_second && usage.service_starts < service.requests_per_second &&
          (usage.first === null || usage.first === ticket)) {
        // A hard request deadline is 12 s. Keep the lease longer so another process
        // cannot reuse the slot while a bounded transport is still active.
        await client.query(`
          INSERT INTO ${tickets}
            (provider_account_id,region,service_code,lane,queued_at,ticket,admitted_at,active,expires_at)
          VALUES ($1,$2,$3,$4,$5,$6,$5,true,$5::timestamptz + interval '15 seconds')
          ON CONFLICT (ticket) DO UPDATE
          SET admitted_at=EXCLUDED.admitted_at,active=true,expires_at=EXCLUDED.expires_at
        `, [...key, now, ticket]);
        return "admitted";
      }
      if (usage.waiting) return "pending";
      if (waitMs <= 0) return "timeout";
      if (usage.queued >= account.queue_capacity || usage.service_queued >= service.queue_capacity) return "full";
      await client.query(`
        INSERT INTO ${tickets} (provider_account_id,region,service_code,lane,queued_at,ticket,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$5::timestamptz + $7 * interval '1 millisecond')
      `, [...key, now, ticket, waitMs]);
      return "pending";
    });
  }

  finish(scope: ModerationQuotaScope, ticket: string, retryAfterMs?: number) {
    return this.transact(scope, async (client, key, _policies, now) => {
      if (retryAfterMs !== undefined) {
        // A service rejection is shared by direct and work callers using that service.
        await client.query(`
          UPDATE ${quotas}
          SET blocked_until=greatest(blocked_until,$4::timestamptz + $5 * interval '1 millisecond')
          WHERE provider_account_id=$1 AND region=$2 AND service_code=$3
        `, [...key.slice(0, 3), now, retryAfterMs]);
      }
      await client.query(`
        UPDATE ${tickets} SET active=false,expires_at=admitted_at + interval '1 second'
        WHERE ticket=$1 AND admitted_at IS NOT NULL
      `, [ticket]);
      await client.query(`DELETE FROM ${tickets} WHERE ticket=$1 AND (admitted_at IS NULL OR expires_at<=$2)`, [ticket, now]);
    });
  }
}
