import type { RoleCard } from '../../../contracts/types';
import { statusBarSource } from '../../../contracts/runtime/work-budget.mjs';
import { authoredXmlPanel } from '../../../contracts/runtime/xml-panels.mjs';
import { validStatusValue } from '../../../contracts/runtime/status-filler.mjs';
export function validateRoleVariables(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return '变量定义必须是 JSON 对象，例如 {"hp":{"type":"number","default":100}}。';
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 32) return '变量最多只能定义 32 个。';
  const allowed = new Set([
    'label',
    'type',
    'description',
    'default',
    'min',
    'max',
    'enum',
    'mutable',
  ]);
  for (const [key, raw] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key))
      return `变量名无效：${key}。`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return `变量 ${key} 的定义必须是对象。`;
    const definition = raw as Record<string, unknown>;
    const unknown = Object.keys(definition).find(
      (field) => !allowed.has(field),
    );
    if (unknown) return `变量 ${key} 包含未支持的字段：${unknown}。`;
    const type = definition.type ?? 'string';
    if (!['string', 'number', 'integer', 'boolean', 'list', 'rating'].includes(String(type)))
      return `变量 ${key} 的类型无效。`;
    if (
      definition.mutable !== undefined &&
      typeof definition.mutable !== 'boolean'
    )
      return `变量 ${key} 的 mutable 必须是布尔值。`;
    if (definition.label !== undefined && typeof definition.label !== 'string')
      return `变量 ${key} 的 label 必须是文本。`;
    if (
      typeof definition.label === 'string' &&
      (!definition.label.trim() ||
        definition.label.length > 80 ||
        definition.label.includes('\0'))
    )
      return `变量 ${key} 的显示名称必须是 1 到 80 个字符的有效文本。`;
    if (
      definition.description !== undefined &&
      typeof definition.description !== 'string'
    )
      return `变量 ${key} 的 description 必须是文本。`;
    if (
      typeof definition.description === 'string' &&
      (definition.description.length > 500 ||
        definition.description.includes('\0'))
    )
      return `变量 ${key} 的用途说明不能超过 500 个字符或包含空字符。`;
    for (const bound of ['min', 'max']) {
      if (
        definition[bound] !== undefined &&
        ((type !== 'number' && type !== 'integer') ||
          typeof definition[bound] !== 'number' ||
          !Number.isFinite(definition[bound]) ||
          (type === 'integer' &&
            !Number.isSafeInteger(definition[bound] as number)))
      )
        return `变量 ${key} 的 ${bound} 无效。`;
    }
    if (
      definition.min !== undefined &&
      definition.max !== undefined &&
      (definition.min as number) > (definition.max as number)
    )
      return `变量 ${key} 的范围无效。`;
    if (
      definition.enum !== undefined &&
      (type === 'list' || type === 'rating' || !Array.isArray(definition.enum) ||
        definition.enum.length < 1 ||
        definition.enum.length > 50)
    )
      return `变量 ${key} 的 enum 无效。`;
    const validValue = (current: unknown) =>
      type === 'list' || type === 'rating' ? validStatusValue(type, current) :
      type === 'string'
        ? typeof current === 'string' && current.length <= 1000
        : type === 'boolean'
          ? typeof current === 'boolean'
          : type === 'integer'
            ? Number.isSafeInteger(current)
            : typeof current === 'number' && Number.isFinite(current);
    if (
      Array.isArray(definition.enum) &&
      definition.enum.some((current) => !validValue(current))
    )
      return `变量 ${key} 的 enum 选项类型无效。`;
    if (definition.default !== undefined) {
      const current = definition.default;
      if (!validValue(current)) return `变量 ${key} 的默认值类型无效。`;
      if (
        typeof current === 'number' &&
        ((definition.min !== undefined &&
          current < (definition.min as number)) ||
          (definition.max !== undefined &&
            current > (definition.max as number)))
      )
        return `变量 ${key} 的默认值超出范围。`;
      if (Array.isArray(definition.enum) && !definition.enum.includes(current))
        return `变量 ${key} 的默认值不在 enum 中。`;
    }
  }
  return '';
}

// Authoring syntax only: no script evaluation, and no change to the persisted API.
// <variables> is removed from static markup; definitions use the existing variables field.
export function declarations(source: string): Record<string, any> {
  const found: Record<string, any> = Object.create(null);
  const stripped = source.replace(/<variables\s*>([\s\S]*?)<\/variables\s*>/gi, (_, json) => {
    let value: unknown;
    try { value = JSON.parse(json); } catch { throw new Error('状态栏中的 <variables> 必须填写有效 JSON。'); }
    const error = validateRoleVariables(value);
    if (error) throw new Error(error);
    for (const [key, definition] of Object.entries(value as Record<string, unknown>)) {
      if (Object.hasOwn(found, key)) throw new Error('状态栏重复定义变量：' + key);
      found[key] = definition;
    }
    return '';
  });
  if (/<\/?variables\b/i.test(stripped)) throw new Error('请完整填写 <variables>…</variables>，不要添加属性或嵌套声明。');
  return found;
}
export function compileStatusBars(role: RoleCard, previous?: RoleCard) {
  const sources = [statusBarSource(role, 'before'), statusBarSource(role, 'after')];
  const variables: Record<string, any> = { ...role.variables };
  // Replacing a declaration updates/removes its owned keys, while keeping legacy definitions.
  if (previous) for (const field of ['before', 'after'] as const) {
    try { for (const key of Object.keys(declarations(statusBarSource(previous, field)))) delete variables[key]; }
    catch { /* A partially typed declaration must not discard the last valid values. */ }
  }
  const declared = new Set<string>();
  for (const source of sources) for (const [key, definition] of Object.entries(declarations(source))) {
    if (declared.has(key)) throw new Error('前后置状态栏重复定义变量：' + key);
    declared.add(key); variables[key] = definition;
  }
  const error = validateRoleVariables(variables);
  if (error) throw new Error(error);
  const markup = sources.map(source => {
    const template = document.createElement('template');
    const view = source.replace(/<variables\s*>[\s\S]*?<\/variables\s*>/gi, '');
    const xml = authoredXmlPanel(view);
    if (xml) return xml.xml;
    template.innerHTML = view;
    return Array.from(template.content.children).map(element => element.outerHTML).join('');
  });
  return { before: markup[0], after: markup[1], variables };
}

