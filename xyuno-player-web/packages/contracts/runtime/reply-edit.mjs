import { Tokenizer, TokenizerMode } from 'parse5';

const hidden = new Set(['script', 'style', 'iframe', 'object', 'template', 'state', 'variables', 'os']);
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Only text ranges are editable. Markup, speakers, images and hidden protocol
// fields stay in the original source; newly typed markup is literal text.
export function replyTextParts(source) {
  const parts = [], skipped = [];
  const characters = token => {
    if (skipped.length) return;
    const { startOffset: start, endOffset: end } = token.location;
    const last = parts.at(-1);
    if (last?.end === start) { last.text += token.chars; last.end = end; }
    else parts.push({ text: token.chars, start, end });
  };
  // Token offsets keep edits in source order even for HTML whose DOM tree
  // builder would move or merge text (notably legacy table content).
  const tokenizer = new Tokenizer({ sourceCodeLocationInfo: true }, {
    onCharacter: characters, onWhitespaceCharacter: characters, onNullCharacter: characters,
    onStartTag(token) {
      if (hidden.has(token.tagName)) skipped.push(token.tagName);
      // Raw HTML text may contain apparent end tags for an outer hidden node.
      // Respect its lexical mode so that it cannot expose hidden text as prose.
      if (token.tagName === 'script') tokenizer.state = TokenizerMode.SCRIPT_DATA;
      else if (['style', 'iframe'].includes(token.tagName)) tokenizer.state = TokenizerMode.RAWTEXT;
      else if (['textarea', 'title'].includes(token.tagName)) tokenizer.state = TokenizerMode.RCDATA;
    },
    onEndTag(token) { const index = skipped.lastIndexOf(token.tagName); if (index >= 0) skipped.length = index; },
    onComment() {}, onDoctype() {}, onEof() {},
  });
  tokenizer.write(source, true);
  return parts.filter(part => part.text.trim());
}

export function editReplyText(source, values) {
  const parts = replyTextParts(source);
  if (!Array.isArray(values) || values.length !== parts.length ||
      values.some(value => typeof value !== 'string' || value.includes('\0')))
    throw new Error('回复内容已变化，请重新打开后编辑。');
  if (!values.some(value => value.trim())) throw new Error('回复正文不能为空。');
  let result = '', offset = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    result += source.slice(offset, part.start) + (values[i] === part.text ? source.slice(part.start, part.end) : escape(values[i]));
    offset = part.end;
  }
  return result + source.slice(offset);
}
