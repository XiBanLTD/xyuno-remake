import type { PromptContent, PromptSection, PromptVariable } from '../../../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/prompt-config.mjs';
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

export type PromptDiffLine = { before?: string; after?: string; beforeLine?: number; afterLine?: number; kind: 'same' | 'added' | 'removed' | 'changed' };
// Align unchanged lines first; pair adjacent removals/additions as modifications.
export function promptLineDiff(before: string, after: string): PromptDiffLine[] {
  const left = before.split('\n'), right = after.split('\n');
  let prefix = 0, suffix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++;
  while (suffix < left.length - prefix && suffix < right.length - prefix && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix++;
  const a = left.slice(prefix, left.length - suffix), b = right.slice(prefix, right.length - suffix);
  const anchors: [number, number][] = [];
  // Bound the alignment matrix for large pasted documents. Common prefix/suffix
  // remain aligned; the changed middle is still displayed in full.
  if (a.length * b.length <= 1_000_000) {
    const rows = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { anchors.push([i++, j++]); }
      else if (rows[i + 1][j] >= rows[i][j + 1]) i++;
      else j++;
    }
  }
  const result: PromptDiffLine[] = [];
  for (let n = 0; n < prefix; n++) result.push({ before: left[n], after: right[n], beforeLine: n + 1, afterLine: n + 1, kind: 'same' });
  let i = 0, j = 0;
  for (const [nextI, nextJ] of [...anchors, [a.length, b.length]]) {
    while (i < nextI || j < nextJ) {
      const hasLeft = i < nextI, hasRight = j < nextJ;
      result.push({ before: hasLeft ? a[i] : undefined, after: hasRight ? b[j] : undefined, beforeLine: hasLeft ? prefix + i + 1 : undefined, afterLine: hasRight ? prefix + j + 1 : undefined, kind: hasLeft && hasRight ? 'changed' : hasLeft ? 'removed' : 'added' });
      if (hasLeft) i++; if (hasRight) j++;
    }
    if (i < a.length && j < b.length) { result.push({ before: a[i], after: b[j], beforeLine: prefix + i + 1, afterLine: prefix + j + 1, kind: 'same' }); i++; j++; }
  }
  for (let n = suffix; n > 0; n--) result.push({ before: left[left.length - n], after: right[right.length - n], beforeLine: left.length - n + 1, afterLine: right.length - n + 1, kind: 'same' });
  return result;
}
