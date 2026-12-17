import { moderatedModelVersions } from "./inference-moderation.js";
import { gatewayModelRoute } from '../business/inference/model-admission.js';
import type { ModelRoute, InferenceAccount } from '../business/ports/inference.js';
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
  registry: { resolve(account: InferenceAccount, model: unknown, configuration: string): Promise<ModelRoute> },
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
      const route = model === gatewayModelRoute.id ? gatewayModelRoute : await registry.resolve(account!, model, options.configuration ?? "");
      const snapshot = await admission.current();
      const selected = snapshot?.models.find(
        (row) => row.id === model && row.provider_id === route.provider_id && row.upstream_model === route.upstream_model,
      );
      const expectedVersion = moderatedModelVersions.get(options);
      if (expectedVersion !== undefined && selected?.version !== expectedVersion)
        throw new BusinessError("conflict", "model_not_available", "模型发布版本已更新，请重试。");
      const reference = selected?.pricing_ref;
      const tenant = (account as { tenant_id?: string } | null)?.tenant_id;
      if (!account || !tenant || !options.requestId || !reference || !selected?.version || !admission.matches(snapshot, account, route, options.configuration ?? ""))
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
          selected?.version,
        ))
      )
        throw new BusinessError(
          "conflict",
          "managed_model_price_unavailable",
          "模型价格版本不可用。",
        );
      try {
        return await source.generate(account, value, {...options, admissionVersion: selected.version});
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
