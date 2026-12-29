import { computed, provide, ref, watch } from 'vue';
import { islandPresenceKey } from './xyuno-context';
import { parseFragment, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { stripCodeFence } from '../../../contracts/runtime/presentation-runtime.mjs';
import type { Session } from '../../../contracts/types';

const attr = (el: Tree.Element, name: string) => el.attrs.find(a => a.name === name)?.value;
const children = (node: Tree.Node) => 'content' in node ? node.content.childNodes : 'childNodes' in node ? node.childNodes : [];
function isPlayer(root: Tree.Element) {
  const expected = new Map([['cen_global_music_wrap','div'], ['cen_music_orb','div'], ['cen_glass_player_panel','div'], ['cen_global_audio','audio']]);
  const stack: Tree.Node[] = [...children(root)];
  while (expected.size && stack.length) {
    const node = stack.pop()!;
    if (!('tagName' in node)) continue;
    const id = attr(node, 'id') || '';
    if (expected.get(id) === node.tagName) expected.delete(id);
    for (const child of children(node)) stack.push(child);
  }
  return expected.size === 0;
}

// Both the source template and the normalized older export can occur in
// stored snapshots. Move only the player; never interpret its script in Vue.
export function splitConversationPlayer(source: string) {
  const registered: string[] = [];
  const unchanged = { showcase: source, island:'', player: '', registered, navigation: false };
  if (!/(?:cen-nav-capsule-core-v1|censy-navigation|censy-music-orb|xyuno-player-stage|censy-dynamic-island|registered-overlay|overlay\s*\.\s*mount)/.test(source)) return unchanged;
  // Locate the nodes in the author's original string. A neighbouring fenced
  // standalone page needs its own original boundaries for style isolation.
  const tree = parseFragment(source, { sourceCodeLocationInfo: true });
  const removed: [number, number][] = [];
  let player = '', island = '', navigation = false;
  const pending: Tree.Node[] = [...tree.childNodes].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!('tagName' in node)) continue;
    const loc = node.sourceCodeLocation;
    const template = node.tagName === 'template' && attr(node, 'id') === 'censy-music-orb';
    const legacy = node.tagName === 'div' && attr(node, 'class')?.split(/\s+/).includes('xyuno-player-stage');
    const marker = node.tagName === 'template' && attr(node, 'data-xyuno-session-widget');
    if (loc && node.tagName === 'template' && (marker === 'censy-navigation' ||
        attr(node, 'id') === 'cen-nav-capsule-core-v1' && isNavigation(node))) {
      navigation = true;
      removed.push([loc.startOffset, loc.endOffset]);
      continue;
    }
    if (loc && (marker || node.tagName === 'script' && !attr(node, 'src'))) {
      const nodes = children(node);
      if (nodes.every(n => n.nodeName === '#text')) {
        const text = nodes.map(n => (n as Tree.TextNode).value).join('');
        if (marker === 'censy-dynamic-island' || text.includes('censy-dynamic-island') &&
            (text.includes('cen-core-audio') || text.includes('parent.document'))) {
          if (!island) island = source.slice(loc.startOffset,loc.endOffset);
          removed.push([loc.startOffset,loc.endOffset]);
          continue;
        }
        if (marker === 'registered-overlay' || /\bxyuno\s*\.\s*overlay\s*\.\s*mount\s*\(/.test(text)) {
          registered.push(text);
          removed.push([loc.startOffset, loc.endOffset]);
          continue;
        }
      }
    }
    if (loc && (template || legacy) && isPlayer(node)) {
      if (!player) player = source.slice(loc.startOffset, loc.endOffset);
      removed.push([loc.startOffset, loc.endOffset]);
      continue;
    }
    if (loc && node.tagName === 'script') {
      const code = node.childNodes.map(n => 'value' in n ? n.value : '').join('');
      if (code.includes('censy-music-orb') && /(?:window\.)?parent\.document/.test(code)) {
        removed.push([loc.startOffset, loc.endOffset]);
      }
    }
    const list = children(node);
    for (let i = list.length - 1; i >= 0; i--) pending.push(list[i]);
  }
  if (!island && !player && !registered.length && !navigation) return unchanged;
  let end = 0, remainder = '';
  for (const [start, stop] of removed.sort((a, b) => a[0] - b[0])) {
    if (start >= end) remainder += source.slice(end, start);
    end = Math.max(end, stop);
  }
  remainder += source.slice(end);
  return { showcase: stripCodeFence(remainder).replace(/<!--[\s\S]*?-->/g, '').trim() ? remainder : '', island, player, registered, navigation };
}

function isNavigation(root: Tree.Element) {
  const ids = new Set(['cen_nav_capsule_hub', 'cen_NAV_Search_Panel', 'CEN_MINI_SEARCH_INP', 'CEN_MINI_JUMP_INP']);
  const nodes: Tree.Node[] = [...children(root)];
  while (ids.size && nodes.length) {
    const node = nodes.pop()!;
    if ('tagName' in node) ids.delete(attr(node, 'id') || '');
    nodes.push(...children(node));
  }
  return !ids.size;
}

export interface SessionWidget {
  kind: 'censy-dynamic-island' | 'registered-overlay';
  script: string;
  scripts?: string[];
  markup?: string;
  css?: string;
}

export function useConversationPlayer(snapshot: () => Session['roleSnapshot'], enabled: () => boolean, scope: () => string) {
  const source = computed(() => {
    const p = snapshot()?.presentation;
    return enabled() && p?.runtime === 'isolated' ? p.showcase || '' : '';
  });
  const parts = computed(() => source.value ? splitConversationPlayer(source.value) : undefined);
  const role = computed(() => {
    const original = snapshot();
    return !original?.presentation || !(parts.value?.island || parts.value?.navigation || parts.value?.player || parts.value?.registered.length) ? original :
      { ...original, presentation: { ...original.presentation, showcase: parts.value.showcase } };
  });
  const islands = ref(new Set<string>());
  provide(islandPresenceKey, (frame, mounted) => {
    if (mounted) islands.value.add(frame);
    else islands.value.delete(frame);
  });
  const island = computed(() => parts.value?.island ? {version:2 as const,runtime:'isolated' as const, showcase:parts.value.island} : undefined);
  const player = computed(() => island.value || islands.value.size ? '' : parts.value?.player || '');
  const widgets = computed<SessionWidget[]>(() => {
    const p = parts.value, items: SessionWidget[] = [];
    if (p?.registered.length) items.push({ kind: 'registered-overlay', script: p.registered[0], scripts: p.registered,
      markup: p.showcase, css: snapshot()?.presentation?.css });
    return items;
  });
  const ready = ref(new Set<SessionWidget['kind']>());
  watch([widgets, scope], () => { ready.value = new Set(); }, { flush: 'sync' });
  const deferShowcase = computed(() => widgets.value.some(w => !ready.value.has(w.kind)));
  const settled = (kind: SessionWidget['kind']) => ready.value.add(kind);
  return { role, island, player, widgets, navigation: computed(() => parts.value?.navigation === true), deferShowcase, settled };
}
