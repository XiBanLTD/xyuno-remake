import { ManagementFailure } from '../business/errors.js';

/** Separate authorities and credentials: Client pricing and Business guardrail. */
export function configuredModelReleaseReferences(env: NodeJS.ProcessEnv) {
  return async (model: Readonly<Record<string, unknown>>) => {
    const priceBase = env.MODEL_PRICE_AUTHORITY_URL;
    const priceToken = env.MODEL_PRICE_AUTHORITY_TOKEN;
    const policyBase = env.MODEL_GUARDRAIL_AUTHORITY_URL;
    const policyToken = env.MODEL_GUARDRAIL_AUTHORITY_TOKEN;
    const reject = (message: string): never => { throw new ManagementFailure('unavailable', message); };
    if (!priceBase || !priceToken || !policyBase || !policyToken)
      reject('模型售价与防护策略校验服务未配置，不能发布或恢复。');
    for (const base of [priceBase!, policyBase!]) {
      let url: URL;
      try { url = new URL(base); } catch { reject('校验服务 URL 无效。'); }
      if (url!.username || url!.password || !(url!.protocol === 'https:' || (url!.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url!.hostname))))
        reject('校验服务必须使用 HTTPS 或本机 HTTP，且不得含 URL 凭据。');
    }
    async function read(base: string, path: string, token: string, label: string) {
      try {
        const response = await fetch(new URL(path, base), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000), redirect: 'error' });
        if (!response.ok) return reject(`${label}校验失败（HTTP ${response.status}），不能发布或恢复。`);
        const result = await response.json() as any;
        if (result?.code !== 'ok' || !result.data || typeof result.data !== 'object') return reject(`${label}校验响应无效。`);
        return result.data;
      } catch (error) {
        if (error instanceof ManagementFailure) throw error;
        return reject(`${label}校验服务不可用，不能发布或恢复。`);
      }
    }
    const price = await read(priceBase!, `/internal/v1/model-prices/${encodeURIComponent(String(model.id))}?pricing_ref=${encodeURIComponent(String(model.pricing_ref))}`, priceToken!, '售价版本');
    if (price.model !== model.id || price.pricing_ref !== model.pricing_ref || price.enabled !== true || !Number.isSafeInteger(price.revision) || price.revision < 1 || price.pricing_ref !== `price:${model.id}:${price.revision}` || !['free','per_success','characters','tokens'].includes(price.mode))
      reject('售价引用不存在、已停用或版本不匹配，不能发布或恢复。');
    const amounts = ['unit_price', 'input_price', 'output_price', 'max_charge'].map(key => price[key]);
    if (!amounts.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) ||
        !(price.mode === 'free' ? amounts.every(value => value === 0) : price.mode === 'per_success' ? price.unit_price > 0 && price.input_price === 0 && price.output_price === 0 && price.max_charge > 0 : price.unit_price === 0 && (price.input_price > 0 || price.output_price > 0) && price.max_charge > 0))
      reject('售价金额或计费模式无效，不能发布或恢复。');
    const policy = await read(policyBase!, `/internal/v1/guardrail-policies/${encodeURIComponent(String(model.guardrail_policy_ref))}`, policyToken!, '防护策略');
    if (policy.ref !== model.guardrail_policy_ref || policy.exists !== true || !['enforce','observe'].includes(policy.mode))
      reject('防护策略不存在或模式不可用，不能发布或恢复。');
    return { pricing_mode: price.mode, guardrail_mode: policy.mode } as import("../ports/model-catalog.js").ModelReleaseVerification;
  };
}
