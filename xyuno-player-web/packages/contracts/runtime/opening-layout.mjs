import { parseFragment } from 'parse5';
import { messageSpeaker } from './semantic-prose.mjs';

export const TAGS = new Set(('state div section article aside header footer main span p br hr strong em b i u s mark small del ins sub sup h1 h2 h3 h4 h5 h6 pre code blockquote q cite abbr time address ul ol li dl dt dd figure figcaption table caption colgroup col thead tbody tfoot tr td th details summary ruby rt rp bdi bdo a img audio video source button input label template style script message narration scene emphasize status svg g path rect circle ellipse line polyline polygon defs linearGradient radialGradient stop clipPath mask text tspan use title desc').toLowerCase().split(' '));

export const layout = /<(?!\/)(?!(?:message|narration|emphasize)(?:\s|\/?>))[a-z]|<(?:message|narration|emphasize)\s+[^>]*\b(?:class|id|style|data-[\w-]+|aria-[\w-]+|hidden)\b/i;
const blocks = new Set('div p section article aside header footer main h1 h2 h3 h4 h5 h6 pre blockquote ul ol li dl dt dd figure figcaption table caption tr th td details summary hr'.split(' '));
const ignore = new Set('img audio video source svg title desc input button label rt rp'.split(' '));
const forbidden = new Set('state script style template'.split(' '));
const prose = new Set(['message','narration','emphasize']);
const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');

// Return only the narrative projection. Never turn attributes, controls or SVG
// metadata into model instructions. Reject incomplete layouts instead of
// replacing the author's source with a partial projection.
export function layoutText(source) {
  if (typeof source !== 'string' || !layout.test(source)) return;
  let invalid = false;
  const tree = parseFragment(source, { sourceCodeLocationInfo:true, onParseError:()=>{ invalid=true; } });
  // parse5 silently discards unmatched closing tags. Don't save a repaired
  // fragment when the author has not finished editing it.
  const ends = new Set();
  const chunks = [];
  let text = '', boundary = false;
  function add(s) {
    if (boundary && text && !text.endsWith('\n') && !s.startsWith('\n')) text+='\n';
    text+=s;
    boundary=false;
  }
  function flush(tag, speaker) {
    if (text.trim()) chunks.push({tag,speaker,text:text.trim()});
    text=''; boundary=false;
  }
  function walk(nodes, depth=0, inside=false, hidden=false) {
    if (depth>64) { invalid=true; return; }
    for (const node of nodes) {
      if (invalid) return;
      if (node.nodeName==='#text') {
        if (!hidden) add(node.value);
        continue;
      }
      if (node.nodeName==='#comment') continue;
      const tag=node.tagName?.toLowerCase(), loc=node.sourceCodeLocation;
      if (loc?.endTag) ends.add(loc.endTag.startOffset);
      const svg=node.namespaceURI==='http://www.w3.org/2000/svg';
      if (!TAGS.has(tag) || forbidden.has(tag) || (!svg && loc && !loc.endTag &&
          !['br','hr','img','input','source','col'].includes(tag))) { invalid=true; return; }
      const skip=hidden || ignore.has(tag) || node.attrs.some(a=>a.name==='hidden' ||
        (a.name==='aria-hidden' && a.value==='true') || a.name==='data-display-only');
      if (skip) { walk(node.childNodes,depth+1,inside,true); continue; }
      if (tag==='br') { add('\n'); continue; }
      if (prose.has(tag)) {
        if (node.attrs.some(a=>a.name==='data-who' && !node.attrs.some(b=>b.name==='speaker' && b.value===a.value) ||
            (tag!=='message' && ['who','speaker'].includes(a.name)))) { invalid=true; return; }
        if (inside) { invalid=true; return; }
        flush();
        walk(node.childNodes,depth+1,true);
        flush(tag,messageSpeaker(node));
      } else {
        if (blocks.has(tag)) boundary=true;
        walk(node.childNodes,depth+1,inside);
        if (blocks.has(tag)) boundary=true;
      }
    }
  }
  walk(tree.childNodes);
  flush();
  if (invalid || !chunks.length) return;
  for (const match of source.matchAll(/<\/[a-z]/gi)) if (!ends.has(match.index)) return;
  if (!chunks.some(c=>c.tag) && !/<(?:[a-z!?]|\/[a-z])/i.test(chunks[0].text)) return chunks[0].text;
  return chunks.map(({tag='narration',speaker,text})=>
    '<'+tag+(speaker?' speaker="'+escape(speaker)+'"':'')+'>'+escape(text)+'</'+tag+'>').join('\n');
}

export function openingForModel(source) {
  return layoutText(source) ?? source;
}
