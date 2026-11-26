import type { PromptContent, PromptSection, PromptVariable } from '../../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/prompt-config.mjs';
export type { PromptContent, PromptSection, PromptVariable };
export const emptyContent = (): PromptContent => ({ sections: [], variables: [], configText: '{}' });
export const newSection = (): PromptSection => ({ id: crypto.randomUUID(), title: '新段落', body: '', enabled: true, includeTitle: true, headingLevel: 2 });
export const newVariable = (): PromptVariable => ({ id: crypto.randomUUID(), name: '', label: '', group: '', description: '', type: 'text', source: 'admin', required: false });
// JSONB may reorder object keys. Compare the submitted JSON data while keeping
// array order and text unchanged; omitted optional fields match undefined fields.
export function samePromptData(before: unknown, after: unknown) {
  const snapshot = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item !== null && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
  return snapshot(before) === snapshot(after);
}
export function moveSection(content: PromptContent, id: string, target: number): PromptContent {
  const sections = [...content.sections], index = sections.findIndex(s => s.id === id);
  if (index < 0 || target < 0 || target >= sections.length) return content;
  const [section] = sections.splice(index, 1); sections.splice(target, 0, section);
  return { ...content, sections };
}
export function sectionChanges(before: PromptContent, after: PromptContent) {
  const changes: string[] = [];
  for (const s of before.sections) if (!after.sections.some(n => n.id === s.id)) changes.push(`删除段落：${s.title}`);
  after.sections.forEach((s, index) => {
    const old = before.sections.find(n => n.id === s.id);
    if (!old) changes.push(`新增段落：${s.title}`);
    else {
      if (before.sections.findIndex(n => n.id === s.id) !== index) changes.push(`段落顺序：${s.title}`);
      if (old.enabled !== s.enabled) changes.push(`段落启停：${s.title}`);
      if (old.body !== s.body) changes.push(`段落正文：${s.title}`);
      if (old.title !== s.title || old.includeTitle !== s.includeTitle || old.headingLevel !== s.headingLevel) changes.push(`段落标题：${s.title}`);
    }
  });
  if (!samePromptData(before.variables, after.variables)) changes.push('变量定义有变化');
  if (before.configText !== after.configText) changes.push('配套配置有变化');
  return changes;
}
export function parseExample(variable: PromptVariable, raw: string): unknown {
  if (variable.type === 'text' || variable.type === 'long_text') return raw;
  return JSON.parse(raw);
}
