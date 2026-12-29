import { Parser, parseFragment, serialize, serializeOuter } from 'parse5';
import { parse, generate, walk } from 'css-tree';
import { parse as parseScript } from '@babel/parser';
import { filterLockedStyles } from './xyuno-author-css.mjs';
import { runtimeHtml, supportsIsolatedTag } from './presentation-runtime.mjs';

import { openingPanelNode } from './opening-panels.mjs';
import { splitLeadingXmlPanel } from './xml-panels.mjs';

const semantic = new Map([['mes','message'],['scenario','narration'],['sce','narration'],['scene','narration'],['message','message'],['narration','narration'],['emphasize','emphasize']]);
const discard = new Set(['script','iframe','object','embed','base','meta','link','template','noscript','title','form','input','button','textarea','select','svg:script']);
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function registersOverlay(source) {
  if (!source.includes('mount') || !source.includes('xyuno') || source.length > 64 * 1024) return false;
  let tree;
  try { tree = parseScript(source, {sourceType:'script'}); } catch { return false; }
  const stack=[tree.program];
  while(stack.length) {
    const n=stack.pop(), callee=n.callee;
    if(n.type==='CallExpression' && callee?.type==='MemberExpression' && !callee.computed && callee.property.name==='mount') {
      const owner=callee.object, root=owner.object;
      if(owner.type==='MemberExpression' && !owner.computed && owner.property.name==='overlay' &&
          (root.type==='Identifier' && root.name==='xyuno' || root.type==='MemberExpression' && !root.computed && root.object.name==='window' && root.property.name==='xyuno') &&
          n.arguments.length>=2 && n.arguments[1].type==='ObjectExpression' &&
          n.arguments[1].properties.some(p=>!p.computed && (p.key?.name==='id'||p.key?.value==='id'))) return true;
    }
    for(const child of Object.values(n)) {
      if(Array.isArray(child)) {for(const item of child) if(item?.type) stack.push(item);}
      else if(child?.type) stack.push(child);
    }
  }
  return false;
}
function inertWidget(parent,kind,source) {
  const template=parseFragment('<template data-xyuno-session-widget="'+kind+'"></template>').childNodes[0];
  template.content.childNodes.push({nodeName:'#text',value:source,parentNode:template.content});
  template.parentNode=parent;
  return template;
}

// This exporter supplies an empty feed and initializes it from three literal arrays.
// Project only these records, never evaluate the script or copy its event handlers.
function restoreExportedFeed(tree, source) {
  if (source.length > 64 * 1024 || !source.includes('weiboContainer') || !source.includes('trendingList') ||
      !['fa-retweet','fa-comment','fa-heart','fa-share'].every(icon => source.includes(icon + '"'))) return false;
  const nodes = [...tree.childNodes], containers = new Map();
  while (nodes.length) {
    const node = nodes.pop();
    const id = node.attrs?.find(a => a.name === 'id')?.value;
    if (id === 'weiboContainer' || id === 'trendingList') {
      if (containers.has(id) || node.tagName !== 'div' || node.childNodes.some(child => child.tagName || child.value?.trim())) return false;
      containers.set(id, node);
    }
    nodes.push(...(node.childNodes || []));
  }
  if (containers.size !== 2) return false;
  let program;
  try { program = parseScript(source, {sourceType: 'script'}).program; } catch { return false; }
  const arrays = new Map();
  function readLiteral(node, depth) {
    if (!node || depth > 5) throw new Error('unsupported feed record');
    if (['StringLiteral','NumericLiteral','BooleanLiteral'].includes(node.type)) return node.value;
    if (node.type === 'ArrayExpression' && node.elements.length <= 64) return node.elements.map(el => readLiteral(el, depth + 1));
    if (node.type !== 'ObjectExpression' || node.properties.length > 16) throw new Error('unsupported feed record');
    const fields = Object.create(null);
    for (const prop of node.properties) {
      if (prop.type !== 'ObjectProperty' || prop.computed || prop.key.type !== 'Identifier' || Object.hasOwn(fields, prop.key.name))
        throw new Error('unsupported feed property');
      fields[prop.key.name] = readLiteral(prop.value, depth + 1);
    }
    return fields;
  }
  try {
    for (const stmt of program.body) {
      if (stmt.type !== 'VariableDeclaration' || stmt.kind !== 'const') continue;
      for (const decl of stmt.declarations) if (['users','trendingTopics','postData'].includes(decl.id.name)) {
        if (decl.init?.type !== 'ArrayExpression') return false;
        arrays.set(decl.id.name, readLiteral(decl.init, 0));
      }
    }
  } catch { return false; }
  const users = arrays.get('users'), trends = arrays.get('trendingTopics'), posts = arrays.get('postData');
  const strings = (record, keys) => keys.every(key => typeof record?.[key] === 'string');
  if (!users?.length || !trends?.length || !posts?.length || !users.every(u => strings(u, ['name','tag','avatarColor']) && /^#[a-f0-9]{6}$/i.test(u.avatarColor)) ||
      !trends.every(t => strings(t, ['topic','count'])) || !posts.every(p => strings(p, ['time','text']) &&
        ['repost','comment','like'].every(k => Number.isSafeInteger(p[k]) && p[k] >= 0) &&
        Array.isArray(p.commentList) && p.commentList.every(c => strings(c, ['n','c'])))) return false;
  const attach = (id, html) => {
    const parent = containers.get(id);
    parent.childNodes = parseFragment(html).childNodes;
    for (const child of parent.childNodes) child.parentNode = parent;
  };
  const action = (icon, label) => '<span class="action-btn"><i class="fas fa-' + icon + '"></i><span>' + label + '</span></span>';
  attach('trendingList', trends.map((t, i) => '<div class="trending-item"><span class="trending-rank rank-' + (i+1) + '">' + (i+1) +
    '</span><span class="trending-topic">' + esc(t.topic) + '</span><span class="trending-count">' + esc(t.count) + '</span></div>').join(''));
  attach('weiboContainer', posts.map((p, i) => {
    const u = users[i % users.length];
    return '<div class="weibo-post"><span class="follow-btn">关注</span><div class="user-info"><span style="width:38px;height:38px;border-radius:50%;display:grid;place-items:center;color:white;background-color:' + u.avatarColor + '">' +
      esc(u.name.slice(0,2)) + '</span><div class="user-details"><div><span class="username">' + esc(u.name) +
      '</span> <span class="user-tag">' + esc(u.tag) + '</span></div><div class="post-time">' + esc(p.time) +
      '</div></div></div><div class="post-content">' + esc(p.text) + '</div><div class="empty-image">【片场路透实拍图】</div><div class="post-actions">' +
      action('retweet', p.repost) + action('comment', p.comment) + action('heart', p.like) + action('share', '分享') +
      '</div><details><summary>评论</summary>' + p.commentList.map(c => '<div class="comment-item"><span class="comment-name">' +
        esc(c.n) + '：</span>' + esc(c.c) + '</div>').join('') + '</details></div>';
  }).join(''));
  return true;
}
// Several exporters append a full independent page after ordinary card markup.
// Detect tokenizer events so a doctype literal inside author JS cannot split the card.
class ImportDocumentParser extends Parser {
  ranges = [];
  onDoctype(token) {
    if(token.name==='html' && token.location) this.ranges.push({start:token.location.startOffset});
    super.onDoctype(token);
  }
  onEndTag(token) {
    const last=this.ranges.at(-1);
    if(token.tagName==='html' && token.location && last && last.end===undefined) last.end=token.location.endOffset;
    super.onEndTag(token);
  }
}
function scopedSheet(css,scope) {
  const ast=parse(css);
  walk(ast,{visit:'Rule', enter(rule) {
    if(this.atrule?.name.endsWith('keyframes') || rule.prelude?.type!=='SelectorList')return;
    rule.prelude.children.forEach((s,item)=>{
      const raw=generate(s);
      const prefix=/^(?:(?:html|body|:root)(?=$|[\s.#:[>+~])\s*)+/i.exec(raw);
      const suffix=prefix?raw.slice(prefix[0].length):raw;
      const separator=prefix&&!/\s$/.test(prefix[0])?'':' ';
      item.data=parse((':where('+scope+')'+separator+suffix).trim(),{context:'selector'});
    });
  }});
  return generate(ast);
}
export function importedMarkup(source, field, target, output, base) {
  if(!base && target==='showcase' && /<!doctype\s+html/i.test(source)){
    const parser=ImportDocumentParser.getFragmentParser(null,{sourceCodeLocationInfo:true});
    parser.tokenizer.write(source,true);
    if(parser.ranges.length){
      const segments=[];let end=0,line=1,lineStart=0,cursor=0;
      const position=offset=>{
        for(;cursor<offset;cursor++)if(source[cursor]==='\n'){line++;lineStart=cursor+1;}
        return {offset,line,column:offset-lineStart+1};
      };
      for(const [i,r] of parser.ranges.entries()){
        if(r.start<end)continue;
        segments.push(importedMarkup(source.slice(end,r.start),field,target,output,position(end)));
        end=r.end??parser.ranges[i+1]?.start??source.length;
        const styles=[],scope='xyuno-import-document-'+(i+1);
        const local={...output,styles,inlineClasses:new Map()};
        const body=importedMarkup(source.slice(r.start,end),field,target,local,position(r.start));
        output.inline=local.inline;
        for(const css of styles)try{output.styles.push(scopedSheet(css,'.'+scope));}
        catch{output.note('conflicts',{code:'CSS_PARSE_FAILED',field,offset:r.start,detail:'内嵌文档样式需要手工修正。'});}
        segments.push('<section class="'+scope+'">'+body+'</section>');
      }
      segments.push(importedMarkup(source.slice(end),field,target,output,position(end)));
      return segments.join('\n');
    }
  }
  if (target === 'opening') {
    const xml = splitLeadingXmlPanel(source);
    if (xml) {
      (output.leading ??= []).push(xml.before);
      source = xml.opening;
    }
  }
  const tree = parseFragment(source, {sourceCodeLocationInfo:true});
  // Inspect the original nodes. Removing an HTML widget's children during
  // sanitization must never promote its labels into model-visible dialogue.
  const dialogueNodes = new Map();
  if (target === 'opening' && output.lumeowDialogue === true) {
    for (const node of tree.childNodes) {
      if (!['div','span'].includes(node.tagName) || !node.sourceCodeLocation?.endTag ||
          node.attrs.find(a => a.name === 'class')?.value.trim() !== 'chat' ||
          !node.attrs.every(a => ['class','who','speaker'].includes(a.name)) ||
          !node.childNodes.every(c => c.nodeName === '#text' || (c.tagName === 'br' && !c.attrs.length))) continue;
      const line = node.childNodes.map(c => c.tagName === 'br' ? '\n' : c.value).join('');
      if (line.trim()) dialogueNodes.set(node,line);
    }
  }
  let restoredFeed;
  if(target === 'showcase' && source.includes('weiboContainer') && field.endsWith('.settings.projectionRoom')){
    const nodes = [...tree.childNodes];
    while(nodes.length){
      const node = nodes.pop();
      if(node.tagName === 'script' && !node.attrs.some(a => a.name === 'src') &&
          restoreExportedFeed(tree,(node.childNodes || []).map(n => n.value || '').join(''))) {restoredFeed=node;break;}
      nodes.push(...(node.childNodes || []));
    }
  }
  const location=node=>{
    const loc=node?.sourceCodeLocation;
    return {line:(base?.line??1)+(loc?.startLine??1)-1,column:(loc?.startCol??1)+((loc?.startLine??1)===1?(base?.column??1)-1:0),offset:(base?.offset??0)+(loc?.startOffset??0)};
  };
  const issue = (group,code,node,detail='') => output.note(group,{code,field,...location(node),detail});
  if(restoredFeed) issue('warnings','STATIC_FEED_IMPORTED',restoredFeed,'已从固定数据恢复微博与热搜，可展开评论。原脚本中的关注、点赞与分享操作不执行。');
  const clean = (parent,depth) => {
    if (depth > 96) throw new Error('HTML 嵌套过深。');
    const kept = [];
    for (const node of parent.childNodes || []) {
      if (!node.tagName) { if(node.nodeName === '#text') kept.push(node); continue; }
      const tag=node.tagName.toLowerCase();
      output.tags[tag]=(output.tags[tag]||0)+1;
      if(target==='showcase' && tag==='template' && node.attrs.some(a=>a.name==='id' && a.value==='cen-nav-capsule-core-v1')) {
        const ids=new Set(), pending=[...(node.content?.childNodes || [])];
        while(pending.length) {
          const entry=pending.pop();
          for(const a of entry.attrs || []) if(a.name==='id') ids.add(a.value);
          pending.push(...(entry.childNodes || []));
        }
        if(['cen_nav_capsule_hub','cen_NAV_Search_Panel','CEN_MINI_SEARCH_INP','CEN_MINI_JUMP_INP'].every(id=>ids.has(id))) {
          kept.push(inertWidget(parent,'censy-navigation',''));
          output.overlays.push({kind:'censy-navigation',field,...location(node),hostControlled:true});
          continue;
        }
      }
      if(tag==='style') {
        const css=(node.childNodes||[]).map(n=>n.value||'').join('');
        output.styles.push(css);
        const classes=new Set();
        try {
          walk(parse(css),{visit:'ClassSelector',enter(selector){classes.add(generate(selector));}});
        } catch { /* importedStyles reports the CSS parse failure. */ }
        issue('warnings','STYLE_DETACHED',node,classes.size
          ? '已提取至样式代码，涉及类名：'+[...classes].join('、') : '已提取至样式代码');
        continue;
      }
      if(tag === 'link' && target === 'showcase'){
        const html = runtimeHtml(serializeOuter(node), {path:'presentation.showcase',externalResources:true});
        if(html){const link=parseFragment(html).childNodes[0];link.parentNode=parent;kept.push(link);continue;}
      }
      if(tag==='script' && output.overlays.length<8) {
        const source=(node.childNodes||[]).map(n=>n.value||'').join('');
        if(target==='showcase' && !node.attrs.some(a=>a.name==='src') && registersOverlay(source)) {
          kept.push(inertWidget(parent,'registered-overlay',source));
          output.overlays.push({kind:'registered-overlay',field,...location(node),sourceRetained:true});
          issue('dropped','TAG_REMOVED',node,'移除可执行 script，已转存独立展示域挂件模板');
          continue;
        }
        if(source.includes('censy-dynamic-island')){
          const tracks=[];
          // Read only full exporter literal records. Dynamic expressions and script bodies are never returned.
          const literals=/\{\s*title\s*:\s*(["'])([^'"\\\r\n]{1,160})\1\s*,\s*url\s*:\s*(["'])(https:\/\/[^'"\\\s]{1,2000})\3\s*(?:,\s*cover\s*:\s*(["'])(https:\/\/[^'"\\\s]{1,2000})\5\s*)?,?\s*\}/g;
          for(const m of source.matchAll(literals)){
            const valid=v=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password;}catch{return false;}};
            if(valid(m[4])&&tracks.length<32)tracks.push({title:m[2],url:m[4],...(m[6]&&valid(m[6])?{cover:m[6]}:{})});
          }
          const retained=target==='showcase' &&
            !node.attrs.some(a=>a.name==='src') && source.includes('parent.document') &&
            source.length<=64*1024 && !output.overlays.some(o=>o.kind==='censy-dynamic-island'&&o.sourceRetained);
          output.overlays.push({kind:'censy-dynamic-island',field,...location(node),tracks,sourceRetained:retained});
          issue('warnings','PLAYER_ADAPTER_REQUIRED',node,
            (retained?'动态岛已在卡片内就地运行。':'动态岛作者脚本已移除。')+' 已识别 '+tracks.length+' 首静态曲目。');
          if(retained){
            kept.push(inertWidget(parent,'censy-dynamic-island',source));
            issue('dropped','TAG_REMOVED',node,'移除可执行 script，已转存展示模板文本');
            continue;
          }
        }
      }
      if(discard.has(tag)) { issue('dropped','TAG_REMOVED',node,tag); continue; }
      if(tag==='variables'||node.attrs.some(a=>a.name==='hidden')) {issue('dropped','HIDDEN_BLOCK_DENIED',node,tag);continue;}
      if(tag==='state' && target==='opening') issue('warnings','STATE_INLINE',node,'状态块保留在开场展示，可在编辑器移入后置栏。');
      if(tag==='stage' && !output.stageEnabled) output.note('warnings',{code:'DISABLED_TAGS_PRESENT',field,...location(node),detail:'舞台描写默认关闭。',action:{type:'enable_switch',tag}});
      if(tag==='think') issue('warnings','DISPLAY_ONLY_TAG',node,'思考标签可以展示，不向模型要求生成。');
      if(!supportsIsolatedTag(tag) && !(target==='opening' && semantic.has(tag))){
        if(node.namespaceURI!=='http://www.w3.org/1999/xhtml'){
          issue('warnings','UNMAPPED_TAG',node,tag+'：无法转换此命名空间的节点，已移除。');
          issue('dropped','TAG_REMOVED',node,tag);
          continue;
        }
        // Keep this a display block in imported openings. Bare text here would
        // instead be promoted to model-visible narration by the opening parser.
        issue('warnings','UNMAPPED_TAG',node,tag+' → span：保留可显示的子内容。');
        node.tagName=node.nodeName='span';
      }
      const attributes=[];
      for(const a of node.attrs||[]) {
        const name=a.name.toLowerCase();
        if(name.startsWith('on')||['srcdoc','formaction','action','srcset'].includes(name)||(['href','src'].includes(name)&&/^(?:javascript|data|blob|file):/i.test(a.value.trim()))) {issue('dropped','ATTRIBUTE_REMOVED',node,name);continue;}
        if(name==='style') {
          try {
            const ast=parse(a.value,{context:'declarationList'}),keep=[],move=[];
            ast.children.forEach(n=>(n.type==='Declaration' && (/^--/.test(n.property)||/^(?:min-|max-)?(?:width|height)$/.test(n.property))?keep:move).push(generate(n)));
            if(move.length){
              const declaration=move.join(';');
              const classes=output.inlineClasses ??= new Map();
              let cls=classes.get(declaration);
              if(!cls){
                cls='xyuno-import-style-'+(++output.inline);
                classes.set(declaration,cls);
                output.styles.push('.'+cls+'{'+declaration+'}');
              }
              const old=node.attrs.find(x=>x.name==='class');
              if(old)old.value+=' '+cls;else node.attrs.push({name:'class',value:cls});
            }
            if(keep.length)attributes.push({...a,value:keep.join(';')});
          } catch {issue('dropped','INVALID_INLINE_STYLE',node);}
          continue;
        }
        attributes.push(a);
      }
      node.attrs=attributes;clean(node,depth+1);kept.push(node);
    }
    parent.childNodes=kept;
  };
  clean(tree,0);
  if(target!=='opening') return serialize(tree).trim();
  const parts=[];
  let leading = true;
  const text=n=>n.nodeName==='#text'?n.value:(n.childNodes||[]).map(text).join('');
  for(const n of tree.childNodes){
    if(n.nodeName==='#text'){if(n.value.trim()){parts.push('<narration>'+esc(n.value.trim())+'</narration>');leading=false;}continue;}
    const block = serializeOuter(n);
    if (leading && openingPanelNode(n)) {
      (output.leading ??= []).push(block);
      continue;
    }
    leading = false;
    if (dialogueNodes.has(n)) {
      const speaker = n.attrs.find(a => a.name === 'who' || a.name === 'speaker')?.value.trim();
      const message = '<message' + (speaker ? ' speaker="' + esc(speaker) + '"' : '') + '>' + esc(dialogueNodes.get(n)) + '</message>';
      parts.push(message);
      output.note('warnings',{code:'TAG_MAPPED',field,...location(n),detail:n.tagName+'.chat → message',before:block.slice(0,60),after:message.slice(0,60)});
      output.convertedLumeowDialogue = true;
      continue;
    }
    const tag=semantic.get(n.tagName);
    if(!tag){
      const explicitFooter = n.tagName === 'state';
      if (explicitFooter && n.childNodes?.some(c=>c.tagName) && output.moved) {
        output.moved.push(serialize(n));
        continue;
      }
      const dialogue = (n.attrs || []).some(a => a.name === 'class' && /(?:^|\s)(?:chat|message|dialogue)(?:$|\s)/i.test(a.value));
      output.note('warnings',{code:'UNSPLIT_BLOCK',field,...location(n),suggested:'body',before:block.slice(0,60),after:block.slice(0,60),detail:'保留在开场正文原位置，仅用于展示。'});
      output.unplaced.push({index:parts.length,html:block,ambiguous:!dialogue});continue;
    }
    if(n.tagName!==tag)output.note('warnings',{code:'TAG_MAPPED',field,...location(n),detail:n.tagName+' → '+tag,before:serializeOuter(n).slice(0,60),after:('<'+tag+'>'+esc(text(n))+'</'+tag+'>').slice(0,60)});
    const who=n.attrs.find(a=>a.name==='speaker'||a.name==='who');
    parts.push('<'+tag+(tag==='message'&&who?' speaker="'+esc(who.value)+'"':'')+'>'+esc(text(n))+'</'+tag+'>');
  }
  return parts.join('\n');
}

export function importedStyles(styles, note) {
  const clean=[], imports=new Map();
  const seen = new Set();
  for(const sheet of styles.filter(Boolean)) {
    const key = sheet.replace(/\s/g,'');
    if (seen.has(key)) continue;
    seen.add(key);
    try{
      const filtered=filterLockedStyles(sheet,(code,detail)=>note('dropped',{field:'styleCode',code,detail}));
      const ast=parse(filtered);
      // Each source <style> has its own legal import prelude. Preserve those
      // imports when the card format combines the blocks into one stylesheet.
      for(const rule of ast.children.toArray()){
        if(rule.type!=='Atrule'||rule.name.toLowerCase()!=='import')break;
        const first=rule.prelude?.children?.first;
        const key=first?.type==='Url'||first?.type==='String'?first.value:generate(rule);
        if (!imports.has(key)) imports.set(key,generate(rule));
        ast.children.shift();
      }
      clean.push(generate(ast));
    } catch {note('conflicts',{field:'styleCode',code:'CSS_PARSE_FAILED',detail:'无法解析的样式需要手动修改。'});}
  }
  return [...imports.values(),...clean].join('\n');
}
