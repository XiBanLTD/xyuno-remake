import { parseFragment } from 'parse5';

// Only unwrap assistant protocol blocks. Literal markup in a question or
// inline example is not a role-play reply and should remain readable.
export function supportReplyText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^<(?:message|narration|scene|think|aside|status|state|os)(?:\s|>)/i.test(text)) return text;
  const parts = [];
  const stack = parseFragment(text).childNodes.slice().reverse();
  while (stack.length) {
    const node = stack.pop();
    if (node === null) { parts.push('\n'); continue; }
    if (node.nodeName === '#text') { parts.push(node.value); continue; }
    if (['think','aside','os','status','state'].includes(node.tagName)) continue;
    if (['message','narration','scene','p','br'].includes(node.tagName)) stack.push(null);
    for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  return parts.join('').trim();
}
