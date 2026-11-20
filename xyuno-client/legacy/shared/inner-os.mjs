// Compatibility boundary for old model output. New OS is generated separately.
export const INNER_OS_LIMIT = 40;

export function limitInnerOs(value = '') {
  const chars = Array.from(String(value).replace(/\r\n?/g, '\n').trim());
  return chars.length > INNER_OS_LIMIT ? chars.slice(0, INNER_OS_LIMIT - 1).join('') + '…' : chars.join('');
}

export function parseInnerOs(output = '', enabled = true, truncate = true) {
  const source = String(output);
  const tags = /<\s*(\/?)\s*os(?=[\s/>]|$)[^>]*(?:>|$)/gi;
  let depth = 0, cursor = 0, start = 0, openings = 0, malformed = false;
  const visible = [], blocks = [];
  for (const match of source.matchAll(tags)) {
    if (!depth) visible.push(source.slice(cursor, match.index));
    if (!match[1]) {
      openings++;
      if (depth) malformed = true;
      else start = match.index + match[0].length;
      depth++;
    } else if (depth) {
      depth--;
      if (!depth) blocks.push(source.slice(start, match.index));
    } else malformed = true;
    if (!match[0].endsWith('>') || /\/\s*>$/.test(match[0])) malformed = true;
    cursor = match.index + match[0].length;
  }
  if (!depth) visible.push(source.slice(cursor));
  malformed ||= depth > 0 || openings > 1;
  const text = visible.join('').trim();
  const innerOs = enabled && !malformed && blocks.length === 1 ? (truncate ? limitInnerOs(blocks[0]) : blocks[0].trim()) : '';
  return { text, innerOs, malformed, changed: text !== source || !!innerOs };
}

export function stripInnerOs(output = '') {
  return parseInnerOs(output, false).text;
}
