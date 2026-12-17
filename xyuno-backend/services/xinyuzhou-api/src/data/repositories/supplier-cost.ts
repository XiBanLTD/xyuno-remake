import { sql } from 'drizzle-orm';

// Only fixed purchase rates and unambiguous complete usage support an estimate.
// Different cache rates require cache evidence; absence is never zero usage.
export const supplierCost = sql`CASE WHEN obs.pairs=1 AND NOT integrity.conflict
    AND (pr.input_rate=pr.cached_rate OR obs.cached_values=1)
    THEN (obs.prompt*pr.input_rate+obs.completion*pr.output_rate
      + CASE WHEN pr.input_rate=pr.cached_rate THEN 0
          ELSE obs.cached*(pr.cached_rate-pr.input_rate) END)/1000000 END`;
// pc.model is the submitted upstream name; e.model is the public model ID.
// Execution ownership is already fixed by pc.user_account/request_id joins.
export const purchaseRate = sql`LEFT JOIN procurement_rates pr
    ON pr.id=pc.rate_id AND pr.account_id=pc.account_id AND pr.model=pc.model`;
