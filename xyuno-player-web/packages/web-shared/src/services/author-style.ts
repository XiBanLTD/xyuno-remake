import { compileDisplayCss } from '../../../contracts/runtime/display-compat.mjs';
import { xyunoWorkSelector } from '../../../contracts/runtime/xyuno-author-css.mjs';
import { themeContrast } from './platform-theme';

type Pixel = [number,number,number,number];
let contrastId = 0;
// Only unambiguous text formatting may keep the platform player surface.
// Unknown properties and explicit resets (even transparent/none) stay authored.
const typography = /^(?:color|font(?:-.*)?|line-height|letter-spacing|word-spacing|text-align|text-indent|text-transform|white-space|word-break|overflow-wrap)$/;
/** §15.3 accessibility guard for the host projection, never the sandbox. */
function contrastGuard(doc: Document, elements: Set<HTMLElement>, authoredColors: string, bubbles: Set<HTMLElement>) {
  if (!elements.size) return '';
  const canvas = doc.createElement('canvas'); canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || !doc.defaultView) return '';
  const color = (value: string): Pixel => {
    ctx.clearRect(0,0,1,1); ctx.fillStyle = value; ctx.fillRect(0,0,1,1);
    const p = ctx.getImageData(0,0,1,1).data; return [p[0],p[1],p[2],p[3]/255];
  };
  const over = (a:Pixel,b:Pixel):Pixel => [a[0]*a[3]+b[0]*(1-a[3]),a[1]*a[3]+b[1]*(1-a[3]),a[2]*a[3]+b[2]*(1-a[3]),1];
  const rgb = (p:Pixel):[number,number,number] => [p[0],p[1],p[2]];
  const css = (p:Pixel) => `rgb(${p.slice(0,3).map(Math.round).join(' ')})`;
  let output = '';
  const corrected = new Map<HTMLElement, Pixel>();
  const visited = new Set<HTMLElement>();
  const black:Pixel=[0,0,0,1],white:Pixel=[255,255,255,1];
  for (const bubble of elements) {
    const targets = [bubble,...bubble.querySelectorAll<HTMLElement>('*')].filter(el=>[...el.childNodes].some(n=>n.nodeType===3&&n.textContent?.trim()));
    for (const el of targets) {
      if (visited.has(el)) continue;
      visited.add(el);
      const custom = authoredColors && el.closest(authoredColors);
      if (!custom && !bubbles.has(bubble)) continue;
      const chain:HTMLElement[]=[];for(let node:HTMLElement|null=el;node;node=node.parentElement)chain.unshift(node);
      let backgrounds:Pixel[]=[[0,0,0,1],[255,255,255,1]];
      for (const node of chain) {
        const backing = corrected.get(node);
        if (backing) { backgrounds = [backing]; continue; }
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

      const id=String(++contrastId);
      if (custom) {
        // Use the least tint that makes the authored ink readable. For image
        // backgrounds, put the backing on the text rather than the whole scene.
        const contrast = (ink: Pixel, bg: Pixel) => themeContrast(rgb(over(ink,bg)),rgb(bg));
        const opaque: Pixel = [...rgb(original),1];
        const ink = Math.max(contrast(original,black),contrast(original,white)) >= 4.5 ? original : opaque;
        // Start at the least readable part of a gradient. If both directions
        // work, choose the nearer endpoint instead of inverting the surface.
        const base = backgrounds.reduce((a,b) => contrast(ink,a) < contrast(ink,b) ? a : b);
        const end = contrast(ink,white) < 4.5 ||
          (contrast(ink,black) >= 4.5 && rgb(base).reduce((a,b) => a+b) < 382.5) ? black : white;
        const mix = (alpha: number): Pixel => {
          const tint: Pixel = [...rgb(end),alpha];
          const [r,g,b] = over(tint,base);
          return [Math.round(r),Math.round(g),Math.round(b),1];
        };
        let lo = 0, hi = 1;
        for (let i = 0; i < 10; i++) {
          const mid = (lo + hi) / 2;
          if (contrast(ink,mix(mid)) >= 4.5) hi = mid;
          else lo = mid;
        }
        const bg = mix(hi);
        // Keep the rounded bubble intact for a single transparent paragraph.
        const parent = el.parentElement;
        const style = doc.defaultView.getComputedStyle(el);
        const surface = parent && parent.childElementCount === 1 && bubbles.has(parent)
          && !parent.hasAttribute('data-xyuno-contrast') && style.backgroundImage === 'none'
          && color(style.backgroundColor)[3] === 0 && ink === original
          && (parent.dataset.customBubble === 'text' || doc.defaultView.getComputedStyle(parent).backgroundImage === 'none')
          && doc.defaultView.getComputedStyle(parent).color === style.color ? parent : el;
        surface.dataset.xyunoContrast = id;
        corrected.set(surface,bg);
        const opacityFix = ink === original ? '' : `color:${css(ink)}!important;`;
        output += `[data-xyuno-contrast="${id}"]{background:${css(bg)}!important;${opacityFix}transition:none!important;}`;
        continue;
      }
      el.dataset.xyunoContrast=id;
      const foreground=score(black)>=score(white)?black:white;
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
  const css = compileDisplayCss(source, workId).cssB.replaceAll(scope, scope + '[data-xyuno-style-owner]');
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
    // Watch only the mounted role surfaces, not every inline style update in chat.
    const themes = new MutationObserver(() => refresh());
    const refresh = () => {
      themes.disconnect();
      for (const owner of doc.querySelectorAll(scope + '[data-xyuno-style-owner]')) {
        themes.observe(owner, { attributes:true, attributeFilter:['data-theme','data-tone','data-scene-mode','style'] });
      }
      // Removing the previous guard must expose the author's final colors,
      // not a halfway color transition that can incorrectly pass contrast.
      const measurement = doc.createElement('style');
      measurement.textContent = `${scope}[data-xyuno-style-owner] [data-custom-bubble],${scope}[data-xyuno-style-owner] [data-custom-bubble] *{transition:none!important}`;
      doc.head.append(measurement);
      guard.disabled = true;
      for(const el of doc.querySelectorAll<HTMLElement>(`${scope} [data-xyuno-contrast]`)) delete el.dataset.xyunoContrast;
      const selectors: string[] = [];
      const colors: string[] = [];
      const nonText: string[] = [];
      const visit = (rules: CSSRuleList) => {
        for (const rule of rules) {
          if (rule.type === 1) {
            const {selectorText, style} = rule as CSSStyleRule;
            selectors.push(selectorText);
            if (style.color) colors.push(selectorText);
            if (Array.from(style).some(property => !typography.test(property))) nonText.push(selectorText);
          }
          else if ('cssRules' in rule) {
            if (rule.type === 4 && !doc.defaultView?.matchMedia((rule as CSSMediaRule).conditionText).matches) continue;
            if (rule.type === 12 && !CSS.supports((rule as CSSSupportsRule).conditionText)) continue;
            visit((rule as CSSGroupingRule).cssRules);
          }
        }
      };
      if (node.sheet) visit(node.sheet.cssRules);
      const surfaceSelector = nonText.join(',');
      const matches = new Set<HTMLElement>();
      for (const el of doc.querySelectorAll<HTMLElement>(`${scope}[data-xyuno-style-owner] :is(.xyuno-message,.xyuno-narration,p.xyuno-dialogue,.message.user > .xyuno-prose)`)) {
        if (selectors.some(selector => { try { return el.matches(selector); } catch { return false; } })) matches.add(el);
      }
      for (const el of marked) if (!matches.has(el)) el.removeAttribute('data-custom-bubble');
      for (const el of matches) {
        // An author can paint the quoted paragraph instead of the outer row.
        // Keep contrast checks on the text even when the default surface stays.
        let textOnly = false;
        if (el.matches('.message.user > .xyuno-prose')) {
          try {
            textOnly = !surfaceSelector || (!el.matches(surfaceSelector) && !el.querySelector(surfaceSelector));
          } catch { /* Keep the authored surface if the selector cannot be evaluated. */ }
        }
        el.setAttribute('data-custom-bubble', textOnly ? 'text' : '');
      }
      marked.clear(); for (const el of matches) marked.add(el);
      const authoredColors = colors.join(',');
      const checked = new Set(matches);
      if (authoredColors) {
        // Colors may be inherited from the work or set only on a nested span.
        // Checking a prose block must not mark it as a custom bubble.
        for (const prose of doc.querySelectorAll<HTMLElement>(`${scope}[data-xyuno-style-owner] :is(.xyuno-prose,.xyuno-message,.xyuno-narration,p.xyuno-dialogue)`)) {
          if (prose.closest(authoredColors) || prose.querySelector(authoredColors)) checked.add(prose);
        }
      }
      guard.textContent = contrastGuard(doc,checked,authoredColors,matches);
      guard.disabled = false;
      // Flush the corrected style before restoring the author's transitions.
      for (const el of checked) void doc.defaultView?.getComputedStyle(el).color;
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
    entry = { node, owners: new Map(), refresh, dispose: () => { observer.disconnect(); themes.disconnect(); doc.defaultView?.removeEventListener('resize', refresh); doc.removeEventListener('transitionend',settle); guard.remove(); for(const el of doc.querySelectorAll<HTMLElement>(`${scope} [data-xyuno-contrast]`)) delete el.dataset.xyunoContrast; for (const el of marked) el.removeAttribute('data-custom-bubble'); } };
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
