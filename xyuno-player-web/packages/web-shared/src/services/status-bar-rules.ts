import { TAGS } from '../../../contracts/runtime/opening-layout.mjs';
import { inspect as inspectPlacement, inspectOpening as inspectProse } from '../../../contracts/runtime/status-bar-rules.mjs';
export { normalizeOpening, OPENING_FORMAT_MESSAGE, STYLE_PLACEMENT_MESSAGE } from '../../../contracts/runtime/status-bar-rules.mjs';

export function inspect(source = '') {
  const result = inspectPlacement(source);
  if (result.valid) return result;
  const size = source.match(/\b(width|height)\s*=/i);
  const property = source.match(/\bstyle\s*=\s*["']\s*([\w-]+)\s*:/i);
  const message = size && result.issues.some(issue => issue.kind === 'attribute') ? `不允许使用 ${size[1]} 宽高属性。`
    : property ? `用了禁止的美化写法（${property[1]}），请移到样式代码。` : '用了禁止的美化写法，请移到样式代码。';
  return { ...result, message };
}

export function inspectOpening(source = '', role?: Parameters<typeof inspectProse>[1]) {
  const result = inspectProse(source, role);
  if (result.valid) return result;
  const tag = Array.from(source.matchAll(/<([\w-]+)\b/gi), match => match[1]).find(name => !TAGS.has(name.toLowerCase()) || ['state','script','style','template'].includes(name.toLowerCase()));
  const message = tag ? `用了禁止的标签 <${tag}>。`
    : result.issues.some(issue => issue.kind === 'attribute') ? '请检查标签属性，静态样式请移到样式代码。'
    : result.issues.some(issue => issue.kind === 'nesting') ? '请检查布局标签是否闭合，避免对白与旁白互相嵌套。'
    : result.issues.some(issue => issue.kind === 'text') ? '请用正文标签包住这段文字。' : '标签没闭合，请检查开场白。';
  return { ...result, message };
}

export function cssIssue(code: string, message: string) {
  if (code === 'css_content') return 'content 只能是符号，不能写字。';
  if (code !== 'css_selector') return message;
  if (message.includes(':has(')) return '不支持 :has()。';
  return /选择器已删除：[.#][\w-]+$/.test(message) && !message.includes('xyuno-')
    ? '选择器必须以 .xyuno-、#xyuno- 或 [data-xyuno-] 开头。' : message;
}
