import type { RuntimeInference } from "./application.js";
import type { ModelAdmission } from "../business/inference/model-admission.js";
import type { ModelTarget } from "../business/model-sync.js";
import type { Database } from "../data/database.js";
import { PgModelPriceTickets } from "../data/model-price-tickets.js";
import { BusinessError } from "../business/rules.js";
export function pricedInference(
  source: RuntimeInference,
  db: Database,
  target: ModelTarget,
  admission: ModelAdmission,
): RuntimeInference {
  const billing =
    db.schema === "webapp2" ? "billing" : `${db.schema.slice(0, 54)}_billing`;
  const tickets = new PgModelPriceTickets(db, target.node_id, billing);
  return {
    ...source,
    budget: (...args) => source.budget(...args),
    cancel: (...args) => source.cancel(...args),
    generate: async (account, value, options) => {
      const model = (value as { model?: string }).model ?? "qwen3.7-plus";
      const snapshot = await admission.current();
      const reference = snapshot?.models.find(
        (row) => row.id === model,
      )?.pricing_ref;
      const tenant = (account as { tenant_id?: string } | null)?.tenant_id;
      if (!account || !tenant || !options.requestId || !reference)
        throw new BusinessError(
          "conflict",
          "managed_model_price_unavailable",
          "模型价格版本不可用。",
        );
      if (
        !(await tickets.authorize(
          account.id,
          tenant,
          options.requestId,
          model,
          reference,
        ))
      )
        throw new BusinessError(
          "conflict",
          "managed_model_price_unavailable",
          "模型价格版本不可用。",
        );
      try {
        return await source.generate(account, value, options);
      } finally {
        await tickets
          .release(account.id, tenant, options.requestId)
          .catch(() =>
            console.error("Model price ticket cleanup deferred to expiry"),
          );
      }
    },
  };
}
