import type { Database } from "./database.js";

export class PgModelPriceTickets {
  constructor(
    private readonly db: Database,
    private readonly node: string,
    private readonly billing: string,
  ) {}
  async release(account: string, tenant: string, request: string) {
    await this.db.query(
      `DELETE FROM "${this.billing}".model_request_price_bindings ticket USING accounts account,"${this.billing}".executions execution
   WHERE account.id=$1 AND account.tenant_id=$2 AND ticket.tenant_id=account.tenant_id AND ticket.user_id=account.upstream_user_id
   AND ticket.request_id=$3 AND ticket.node_id=$4 AND execution.tenant_id=ticket.tenant_id AND execution.user_id=ticket.user_id AND execution.request_id=ticket.request_id`,
      [account, tenant, request, this.node],
    );
  }
  async authorize(
    account: string,
    tenant: string,
    request: string,
    model: string,
    reference: string,
    version?: number,
  ) {
    return this.db.transaction(async (client) => {
      const owner = (
        await client.query<{ upstream_user_id: string }>(
          "SELECT upstream_user_id FROM accounts WHERE id=$1 AND tenant_id=$2",
          [account, tenant],
        )
      ).rows[0]?.upstream_user_id;
      if (!owner) return false;
      const key = [tenant, owner, request];
      // A completed reservation retains its immutable price snapshot and replay path.
      if (
        (
          await client.query(
            `SELECT 1 FROM "${this.billing}".executions WHERE tenant_id=$1 AND user_id=$2 AND request_id=$3 AND model=$4`,
            [...key, model],
          )
        ).rowCount
      )
        return true;
      const bindings = await client.query(
        `SELECT 1 FROM "${this.billing}".model_price_bindings WHERE tenant_id=$1 AND node_id=$2 AND model=$3 AND pricing_ref=$4 AND valid_until>now() FOR SHARE`,
        [tenant, this.node, model, reference],
      );
      const price = await client.query(
        `SELECT revision FROM "${this.billing}".prices WHERE model=$1 AND enabled AND 'price:'||model||':'||revision=$2 FOR SHARE`,
        [model, reference],
      );
      if (!bindings.rowCount || !price.rowCount) return false;
      await client.query(
        `DELETE FROM "${this.billing}".model_request_price_bindings WHERE ctid IN (SELECT ctid FROM "${this.billing}".model_request_price_bindings WHERE expires_at<=now() ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED)`,
      );
      await client.query(
        `INSERT INTO "${this.billing}".model_request_price_bindings(tenant_id,user_id,request_id,node_id,model,pricing_ref,model_version) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
        [...key, this.node, model, reference, version ?? null],
      );
      const ticket = await client.query(
        `SELECT 1 FROM "${this.billing}".model_request_price_bindings WHERE tenant_id=$1 AND user_id=$2 AND request_id=$3 AND node_id=$4 AND model=$5 AND pricing_ref=$6 AND model_version IS NOT DISTINCT FROM $7::integer AND expires_at>now()`,
        [...key, this.node, model, reference, version ?? null],
      );
      return Boolean(ticket.rowCount);
    });
  }
}
