import { parse, generate, walk } from 'css-tree';
import { parseFragment } from 'parse5';
import { inspectPresentation, compileAuthorCss } from './role-presentation.mjs';

// Explicit aliases for the old semantic renderer. No substring replacement:
// strings, declarations, unrelated class names and unknown rules stay intact.
export const LEGACY_SELECTORS = Object.freeze({
  'markdown-body': 'xyuno-prose',
  'lumeow-message-bubble': 'xyuno-message',
  'lumeow-message-emphasize': 'xyuno-emphasize',
  'lumeow-message-scenario': 'xyuno-scene',
  'lumeow-message-narration': 'xyuno-narration',
  'lumeow-message-charname': 'xyuno-speaker',
});

/** Read-only proposal. Callers must inspect ready and retain original content. */
export function proposeLegacyPresentation(content) {
  const original = structuredClone(content), proposed = structuredClone(content);
  const presentation = original.presentation || {}, source = presentation.css || '';
  const changes = [], unresolved = [], declarationDiagnostics = [], classes = new Set();
  for (const key of ['before', 'after', 'showcase']) {
    const stack = [parseFragment(presentation[key] || '')];
    while (stack.length) {
      const node = stack.pop();
      for (const attr of node.attrs || []) if (attr.name === 'class')
        for (const name of attr.value.split(/\s+/)) if (name) classes.add(name);
      stack.push(...node.childNodes || []);
    }
  }
  const before = inspectPresentation(presentation, original.variables);
  let ast;
  try {
    ast = parse(source, { positions: true, parseCustomProperty: true,
      onParseError: error => { throw error; } });
    walk(ast, { visit: 'Rule', enter(rule) {
      if (rule.prelude?.type !== 'SelectorList') return;
      // The normal compiler stops at an unknown selector. Check declarations
      // separately so that an unsafe value cannot be hidden behind that error.
      // This surrogate is diagnostic only; it never enters proposed content.
      for (const diagnostic of compileAuthorCss('.xyuno-card' + generate(rule.block)).diagnostics)
        declarationDiagnostics.push({ ...diagnostic, selector: generate(rule.prelude), line: rule.loc?.start.line });
      for (const selector of rule.prelude.children) {
        const from = generate(selector), first = selector.children.first;
        const originalSelector = parse(from, { context: 'selector' });
        let unknown = false;
        // Root custom properties keep their inheritance inside the author card.
        // Moving root font sizing or geometry is not known to be equivalent.
        if (from === ':root' && [...rule.block.children].every(d => d.type === 'Declaration' && d.property.startsWith('--'))) {
          selector.children = parse('.xyuno-card', { context: 'selector' }).children;
        } else {
          walk(selector, n => {
            if (n.type === 'ClassSelector' && LEGACY_SELECTORS[n.name]) n.name = LEGACY_SELECTORS[n.name];
          });
          if (first?.type === 'ClassSelector' && classes.has(first.name) && !first.name.startsWith('xyuno-'))
            selector.children = parse('.xyuno-card ' + generate(selector), { context: 'selector' }).children;
          else if (first?.type === 'ClassSelector' && !first.name.startsWith('xyuno-')) unknown = true;
          else if (first?.type === 'PseudoClassSelector' && first.name === 'root') unknown = true;
          // Keep the whole selector if any legacy name has no defined mapping.
          walk(selector, n => { if (n.type === 'ClassSelector' && n.name.startsWith('lumeow-')) unknown = true; });
        }
        if (unknown) {
          selector.children = originalSelector.children;
          unresolved.push({ selector: from, reason: '没有已确认的等价映射，保留原规则。' });
        }
        const to = generate(selector);
        if (from !== to) changes.push({ from, to, line: selector.loc?.start.line });
      }
    } });
    proposed.presentation = { ...presentation, css: generate(ast) };
  } catch (error) {
    unresolved.push({ reason: 'CSS 无法完整解析，未生成转换内容。', message: error.message });
  }
  const after = inspectPresentation(proposed.presentation, proposed.variables);
  return { original, proposed, changes, unresolved, before: before.diagnostics,
    after: after.diagnostics, declarationDiagnostics, ready: !unresolved.length && !declarationDiagnostics.some(d => d.level === 'error') && !after.diagnostics.some(d => d.level === 'error') };
}
