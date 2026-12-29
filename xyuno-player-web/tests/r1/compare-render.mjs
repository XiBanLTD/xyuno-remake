// R1 复核：同一展示模板分别经 v1 与 V4 contracts 的 inspectPresentation + renderPresentation，
// 比较输出 document 中的 CSS 规则集合与 SVG 属性。V4 取自本目录 packages/contracts（V4 8c08553 副本），v1 取自 xyuno-backend。
// 用法：bun run tests/r1/compare-render.mjs <样例文件> [--json]
import { readFile } from 'node:fs/promises';
import { parse, generate, walk } from 'css-tree';
const [samplesPath, flag] = process.argv.slice(2);
const samples = JSON.parse(await readFile(samplesPath || '', 'utf8'));
const v1 = await import('../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/role-presentation.mjs');
const v4 = await import('../../packages/contracts/runtime/role-presentation.mjs');
function rulesOf(document) {
  const rules = new Map();
  for (const [, css] of document.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    let ast;
    try { ast = parse(css.replace(/\\3c /g, '<')); } catch { continue; }
    walk(ast, { visit: 'Rule', enter(rule) {
      const media = this.atrule ? '@' + this.atrule.name + ' ' + generate(this.atrule.prelude || { type: 'Raw', value: '' }) + ' ' : '';
      const key = media + generate(rule.prelude);
      rules.set(key + '{' + generate(rule.block) + '}', key);
    } });
  }
  return rules;
}
const svgAttrs = (html) => ({ viewBox: (html.match(/viewBox=/gi) || []).length, preserveAspectRatio: (html.match(/preserveAspectRatio=/gi) || []).length });
const rows = [];
for (const sample of samples) {
  const p = sample.content.presentation;
  if (!p) continue;
  const out = {};
  for (const [name, api] of [['v1', v1], ['v4', v4]]) {
    const checked = api.inspectPresentation(structuredClone(p), sample.content.variables);
    const rendered = api.renderPresentation({ presentation: checked.presentation, variables: sample.content.variables, character: sample.content.characterName || sample.title, text: sample.content.opening || '', opening: true });
    out[name] = { valid: checked.valid, saved: JSON.stringify(checked.presentation), rules: rulesOf(rendered.document), svg: svgAttrs(JSON.stringify(checked.presentation)), documentSvg: svgAttrs(rendered.document) };
  }
  const only = (a, b) => [...a.rules].filter(([k]) => !b.rules.has(k)).map(([, sel]) => sel);
  rows.push({ sample: sample.name, v1Valid: out.v1.valid, v4Valid: out.v4.valid, savedIdentical: out.v1.saved === out.v4.saved, rules: { v1: out.v1.rules.size, v4: out.v4.rules.size, onlyV1: only(out.v1, out.v4).length, onlyV4: only(out.v4, out.v1).length },
    savedSvg: { v1: out.v1.svg, v4: out.v4.svg }, savedLength: { v1: out.v1.saved.length, v4: out.v4.saved.length }, renderedSvg: { v1: out.v1.documentSvg, v4: out.v4.documentSvg },
    detail: flag === '--json' ? { onlyV1: only(out.v1, out.v4), onlyV4: only(out.v4, out.v1) } : undefined });
}
console.log(JSON.stringify(rows, null, 1));
