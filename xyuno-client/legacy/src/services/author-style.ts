import { compileAuthorCss } from '../../shared/role-presentation.mjs';
import { xyunoWorkSelector } from '../../shared/xyuno-author-css.mjs';
import { themeContrast } from './platform-theme';

type Pixel = [number,number,number,number];
let contrastId = 0;
/** §15.3 accessibility guard for the host projection, never the sandbox. */
function contrastGuard(doc: Document, elements: Set<HTMLElement>) {
  const canvas = doc.createElement('canvas'); canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d');
  if (!ctx || !doc.defaultView) return '';
  const color = (value: string): Pixel => {
    ctx.clearRect(0,0,1,1); ctx.fillStyle = value; ctx.fillRect(0,0,1,1);
    const p = ctx.getImageData(0,0,1,1).data; return [p[0],p[1],p[2],p[3]/255];
  };
  const over = (a:Pixel,b:Pixel):Pixel => [a[0]*a[3]+b[0]*(1-a[3]),a[1]*a[3]+b[1]*(1-a[3]),a[2]*a[3]+b[2]*(1-a[3]),1];
  const rgb = (p:Pixel):[number,number,number] => [p[0],p[1],p[2]];
  const css = (p:Pixel) => `rgb(${p.slice(0,3).map(Math.round).join(' ')})`;
  let output = '';
  for (const bubble of elements) {
    const targets = [bubble,...bubble.querySelectorAll<HTMLElement>('*')].filter(el=>[...el.childNodes].some(n=>n.nodeType===3&&n.textContent?.trim()));
    for (const el of targets) {
      const chain:HTMLElement[]=[];for(let node:HTMLElement|null=el;node;node=node.parentElement)chain.unshift(node);
      let backgrounds:Pixel[]=[[0,0,0,1],[255,255,255,1]];
      for (const node of chain) {
        const style=doc.defaultView.getComputedStyle(node),base=color(style.backgroundColor);
        backgrounds=backgrounds.map(bg=>over(base,bg));
        if(style.backgroundImage!=='none') {
          const stops=style.backgroundImage.match(/(?:rgba?|hsla?|oklch|oklab|color|lab|lch)\([^)]*\)/g);
          // Unknown/image backgrounds can contain either extreme. A fully
          // opaque child surface will naturally replace these bounds.
          const layers:Pixel[]=stops?.length&&!style.backgroundImage.includes('url(')?stops.map(color):[[0,0,0,1],[255,255,255,1]];
          backgrounds=layers.flatMap(layer=>backgrounds.map(bg=>over(layer,bg))).slice(0,64);
        }
      }
      const original=color(doc.defaultView.getComputedStyle(el).color);
      const score=(fg:Pixel)=>Math.min(...backgrounds.map(bg=>themeContrast(rgb(over(fg,bg)),rgb(bg))));
      if(score(original)>=4.5)continue;
      const black:Pixel=[0,0,0,1],white:Pixel=[255,255,255,1];
      const foreground=score(black)>=score(white)?black:white;
      const id=String(++contrastId);el.dataset.xyunoContrast=id;
      // For an image/gradient spanning both luminance extremes, changing
      // foreground alone cannot meet 4.5. Back only the text element with the
      // existing platform paper; preserve the author's other visual choices.
      const fallback=score(foreground)<4.5;
      const ink=fallback?color(doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue('--ink')):foreground;
      output+=`[data-xyuno-contrast="${id}"]{color:${css(ink)}!important;transition:none!important;${fallback?'background:var(--paper)!important;':''}}`;
    }
  }
  return output;
}

const documents = new WeakMap<Document, Map<string, { node: HTMLStyleElement; owners: Map<symbol, string>; refresh: () => void; dispose: () => void }>>();

/** Reference counted per owner document; preview styles never enter the host. */
export function attachAuthorStyle(doc: Document, workId: string, source: string) {
  const scope = xyunoWorkSelector(workId);
  const css = compileAuthorCss(source, workId).cssB.replaceAll(scope, scope + '[data-xyuno-style-owner]');
  let records = documents.get(doc);
  if (!records) { records = new Map(); documents.set(doc, records); }
  let entry = records.get(workId);
  if (!entry) {
    const node = doc.createElement('style');
    const guard = doc.createElement('style');
    node.dataset.xyunoWork = workId;
    guard.dataset.xyunoContrastGuard = workId;
    doc.head.append(node,guard);
    const marked = new Set<HTMLElement>();
    const refresh = () => {
      // Removing the previous guard must expose the author's final colors,
      // not a halfway color transition that can incorrectly pass contrast.
      const measurement = doc.createElement('style');
      measurement.textContent = `${scope}[data-xyuno-style-owner] [data-custom-bubble],${scope}[data-xyuno-style-owner] [data-custom-bubble] *{transition:none!important}`;
      doc.head.append(measurement);
      guard.disabled = true;
      for(const el of doc.querySelectorAll<HTMLElement>(`${scope} [data-xyuno-contrast]`)) delete el.dataset.xyunoContrast;
      const selectors: string[] = [];
      const visit = (rules: CSSRuleList) => {
        for (const rule of rules) {
          if (rule.type === 1) selectors.push((rule as CSSStyleRule).selectorText);
          else if ('cssRules' in rule) {
            if (rule.type === 4 && !doc.defaultView?.matchMedia((rule as CSSMediaRule).conditionText).matches) continue;
            if (rule.type === 12 && !CSS.supports((rule as CSSSupportsRule).conditionText)) continue;
            visit((rule as CSSGroupingRule).cssRules);
          }
        }
      };
      if (node.sheet) visit(node.sheet.cssRules);
      const matches = new Set<HTMLElement>();
      for (const el of doc.querySelectorAll<HTMLElement>(`${scope}[data-xyuno-style-owner] :is(.xyuno-message,.xyuno-narration,p.xyuno-dialogue,.message.user > .xyuno-prose)`)) {
        if (selectors.some(selector => { try { return el.matches(selector); } catch { return false; } })) matches.add(el);
      }
      for (const el of marked) if (!matches.has(el)) el.removeAttribute('data-custom-bubble');
      for (const el of matches) el.setAttribute('data-custom-bubble', '');
      marked.clear(); for (const el of matches) marked.add(el);
      guard.textContent = contrastGuard(doc,matches);
      guard.disabled = false;
      // Flush the corrected style before restoring the author's transitions.
      for (const el of matches) void doc.defaultView?.getComputedStyle(el).color;
      measurement.remove();
    };
    // Observe only the host document, never descend into an iframe. Mark the
    // elements actually matched by the compiled page projection, not every
    // bubble merely because an author styled a different part of the work.
    const observer = new MutationObserver(refresh);
    observer.observe(doc.body, { childList: true, subtree: true });
    observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['style','data-theme'] });
    doc.defaultView?.addEventListener('resize', refresh);
    const settle = (event:TransitionEvent) => { if(event.target instanceof HTMLElement && [...marked].some(el=>el===event.target||el.contains(event.target as Node)))refresh(); };
    doc.addEventListener('transitionend',settle);
    entry = { node, owners: new Map(), refresh, dispose: () => { observer.disconnect(); doc.defaultView?.removeEventListener('resize', refresh); doc.removeEventListener('transitionend',settle); guard.remove(); for(const el of doc.querySelectorAll<HTMLElement>(`${scope} [data-xyuno-contrast]`)) delete el.dataset.xyunoContrast; for (const el of marked) el.removeAttribute('data-custom-bubble'); } };
    records.set(workId, entry);
  }
  const token = Symbol('xyuno-style-owner');
  entry.owners.set(token, css);
  entry.node.textContent = css;
  entry.refresh();
  return () => {
    entry!.owners.delete(token);
    if (!entry!.owners.size) { entry!.dispose(); entry!.node.remove(); records!.delete(workId); }
    else { entry!.node.textContent = [...entry!.owners.values()].at(-1)!; entry!.refresh(); }
  };
}
