import { requireValue } from '../../server-runtime/errors.mjs';
const products = new Map(Object.entries({
  "qwen3.7-plus": "bluecatfree",
  "qwen38-flash": "bluecat3.8flash",
  "qwen4max": "bluecat4max",
  "deepseek-flash": "bigfish4.1flash",
  "gemini-3.1-pro-preview-c-ep": "hachimi3.1pro",
  "gemini-3.8-flash-c-pg": "hachimi3.8flash",
  "gemini-4-argon-c-ep": "hachimi4argon",
  "gemini-helium": "hachimi4helium",
  "gemini-4-carbon": "hachimi4carbon",
  "gemini-4-neon": "hachimi4neon"
}));
const routes = new Map([...products].map(([route, product]) => [product, route]));
// A separate namespace keeps old device snapshots readable after delisting.
export const extensionId = id => typeof id === 'string' && /^ext-[a-z0-9][a-z0-9._-]{0,59}$/.test(id);
export const productModel = id => extensionId(id) ? 'ext.' + id.slice(4) :
  products.get(id) ?? (routes.has(id) ? id : 'retired');
export function registerProduct(id) {
  requireValue(extensionId(id), 'invalid_model', '扩展产品代号无效。');
  routes.set(productModel(id), id);
}
function routeModel(id) {
  requireValue(routes.has(id),'invalid_model','请刷新页面并重新选择模型。',400);
  return routes.get(id);
}

export function readModelSelection(value) {
  if (value && Object.hasOwn(value,'model')) value.model = routeModel(value.model);
  if (value?.chat_quote && Object.hasOwn(value.chat_quote,'model')) value.chat_quote.model = routeModel(value.chat_quote.model);
}

// Only touch typed envelope fields, never author content, variables or encrypted parts.
export function presentModels(reply) {
  for (const row of [reply?.directory, reply?.screen?.conversation, reply?.result,
    reply?.result?.conversation, reply?.result?.result, reply?.billing, reply?.result?.billing,
    reply?.screen?.summary, reply?.result?.summary,...(reply?.billing?.memories ?? []),
    ...(reply?.result?.billing?.memories ?? [])]) {
    if (typeof row?.model === 'string') row.model = productModel(row.model);
    if (typeof row?.execution_model === 'string') row.execution_model = productModel(row.execution_model);
    if (typeof row?.summary_model === 'string') row.summary_model = productModel(row.summary_model);
  }
  return reply;
}
