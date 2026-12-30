// 输入风控提示（批 6，C3、H6）：当前用户输入的检测通过、但命中了标签时，按标签把运营写好的提示固定进本轮请求的系统提示。
// 标签只来自服务端的检测结果。V4 还会把命中的文字替换成替换文本；v1 的检测结果没有字符位置，且被拒绝的输入根本不会送到模型，所以这里没有替换。
export const KNOWN_LABELS = Object.freeze([
  'pornographic_adult', 'sexual_prompts', 'sexual_terms', 'sexual_suggestive', 'political_figure', 'political_entity', 'political_n', 'political_p', 'political_a',
  'violent_extremist', 'violent_incidents', 'violent_weapons', 'contraband_drug', 'contraband_gambling', 'contraband_act', 'contraband_entity',
  'inappropriate_discrimination', 'inappropriate_religion', 'sexual_orientation', 'inappropriate_ethics', 'inappropriate_profanity', 'inappropriate_oral',
  'inappropriate_superstition', 'inappropriate_nonsense', 'pt_to_sites', 'pt_by_recruitment', 'pt_to_contact', 'religion_b', 'religion_t', 'religion_c',
  'religion_i', 'religion_h', 'ad_compliance', 'political_prompts', 'violent_extremists', 'violent_prompts', 'privacy_p', 'privacy_b', 'customized',
]);
/** 没有单独设置开关的已知标签，按 V4 的默认：这些标签命中即处理。 */
export const DEFAULT_INTERCEPT = Object.freeze(new Set([
  'political_n', 'political_p', 'political_a', 'violent_extremist', 'violent_extremists', 'violent_incidents', 'privacy_p', 'pornographic_adult', 'sexual_terms',
  'sexual_suggestive', 'sexual_prompts', 'violent_weapons', 'violent_prompts', 'contraband_drug', 'contraband_gambling', 'contraband_act', 'contraband_entity',
  'inappropriate_discrimination', 'inappropriate_profanity', 'inappropriate_religion', 'customized',
]));
export const PROMPT_LIMIT = 400;
export const LABEL_LIMIT = 200;
export const validLabel = label => typeof label === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(label) && label !== 'nonLabel';
const validPrompt = value => typeof value === 'string' && value.length <= PROMPT_LIMIT && !value.includes('\0');
/** 空配置：没有任何提示，检测应答与请求都和没有这项功能时一样。 */
export const emptyLabelPrompts = () => ({ revision: 0, general_prompt: '', prompts: {}, intercept: {} });
/**
 * 校验一份配置并整理成存储形态：`general_prompt` 是没有单独提示的标签用的通用提示，`prompts[label]` 是单个标签的提示（空串表示该标签不用通用提示），
 * `intercept[label]` 是该标签命中时是否处理。返回错误说明或 `{ value }`。
 */
export function checkLabelPrompts(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: '配置必须是 JSON 对象。' };
  const { general_prompt: general = '', prompts = {}, intercept = {} } = input;
  if (!validPrompt(general)) return { error: `通用提示最多 ${PROMPT_LIMIT} 字符。` };
  const entries = value => value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : null;
  const p = entries(prompts), i = entries(intercept);
  if (!p || p.length > LABEL_LIMIT || !p.every(([label, text]) => validLabel(label) && validPrompt(text))) return { error: `标签提示无效，最多 ${LABEL_LIMIT} 个标签，每项最多 ${PROMPT_LIMIT} 字符。` };
  if (!i || i.length > LABEL_LIMIT || !i.every(([label, on]) => validLabel(label) && typeof on === 'boolean')) return { error: '标签处理开关无效。' };
  return { value: { general_prompt: general.trim(), prompts: Object.fromEntries(p.map(([label, text]) => [label, text.trim()])), intercept: Object.fromEntries(i) } };
}
/** 某个标签命中时是否处理：运营设置过就按设置，否则已知标签按 V4 的默认，未知标签不处理。 */
export const intercepts = (config, label) => config.intercept[label] ?? DEFAULT_INTERCEPT.has(label);
/**
 * 本轮要追加的系统提示：命中且要处理的标签，各取自己的提示（没写过就取通用提示，写成空串就不加），去重后按行连接。
 * `labels` 取自检测结果；格式不对的标签忽略，不让一个坏标签拦住整轮。
 */
export function promptForLabels(config, labels) {
  if (!config || !Array.isArray(labels)) return '';
  const texts = [...new Set(labels.filter(validLabel))].filter(label => intercepts(config, label))
    .map(label => (Object.hasOwn(config.prompts, label) ? config.prompts[label] : config.general_prompt).trim());
  return [...new Set(texts.filter(Boolean))].join('\n');
}
