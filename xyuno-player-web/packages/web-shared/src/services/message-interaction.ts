import { renderProse, isProtagonistSpeaker } from '../../../contracts/runtime/semantic-prose.mjs';
import { normalizePureChatReply } from '../../../contracts/runtime/pure-chat.mjs';

// The same segmentation runs against trusted rendered prose in the host and
// inside frames. Frames send indices only; their authored text is never trusted
// as a speech request by the host.
export function dialogueRanges(root: HTMLElement, speaker: string, matchesSpeaker = isProtagonistSpeaker, allSpeakers = false, sentenceEnds = false) {
  const prose = root.matches('.xyuno-prose') ? root : root.querySelector<HTMLElement>('.xyuno-prose');
  if (!prose) return [];
  const multiCharacter = prose.dataset.xyunoMultiCharacter === 'true';
  const messages = [...prose.querySelectorAll<HTMLElement>('.xyuno-message')]
    .filter(line => {
      const name = line.getAttribute('speaker') || '';
      return allSpeakers || ((!multiCharacter || name && speaker) && matchesSpeaker(name, speaker));
    });
  const legacy = multiCharacter ? [] : [...prose.querySelectorAll<HTMLElement>('.xyuno-dialogue')]
    .filter(line => !line.closest('.xyuno-message,.xyuno-narration,.xyuno-scene,.xyuno-status'));
  const results: { text: string; range: Range; protagonist: boolean }[] = [];
  let previous: { line: HTMLElement; speaker: string; trailingNarration: boolean } | undefined;
  for (const line of [...messages, ...legacy].sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1)) {
    for (const block of [line]) {
      const walker = root.ownerDocument.createTreeWalker(block, 4);
      const nodes: Text[] = [];
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (!node.parentElement?.closest('.xyuno-speaker,.xyuno-mini-avatar,.xyuno-default-avatar,.xyuno-think,button,.xyuno-os-area,.xyuno-os-panel')) nodes.push(node);
      }
      const text = nodes.map(node => node.data).join('');
      let from = 0, to = text.length;
      let lineSpeaker = line.getAttribute('speaker') || '';
      let trailingNarration = false;
      if (line.classList.contains('xyuno-dialogue')) {
        const named = text.match(/^\s*([^：:\n“「『"]{1,30})[：:]\s*/);
        if (named) {
          if (!allSpeakers && !matchesSpeaker(named[1], speaker)) continue;
          lineSpeaker = named[1].trim();
          from = named[0].length;
        }
        const quoted = text.slice(from).match(/^\s*([“「『"])/);
        if (quoted) {
          from += quoted[0].length;
          const closing: Record<string, string> = { '“': '”', '「': '」', '『': '』', '"': '"' };
          const end = text.indexOf(closing[quoted[1]], from);
          if (end >= 0) { to = end; trailingNarration = Boolean(text.slice(end + 1).trim()); }
        }
      }
      const pure = prose.dataset.xyunoPureChat === 'true' || line.classList.contains('xyuno-message-bubble-vc');
      if (pure && line.classList.contains('xyuno-message')) {
        const description = text.slice(from, to).match(/^\s*(?:「[^「」]*」|（[^（）]*）|\([^()]*\))\s*/);
        if (description) from += description[0].length;
      }
      // Punctuation is a pause, not a new speech control. Adjacent dialogue
      // blocks also form one run unless narration or another speaker intervenes.
      {
        const value = text.slice(from, to).trim();
        if (!value) continue;
        const start = from + text.slice(from, to).indexOf(value), end = start + value.length;
        if (sentenceEnds) {
          for (const {segment, index} of new Intl.Segmenter('zh', {granularity:'sentence'}).segment(value)) {
            if (!/[\p{L}\p{N}]/u.test(segment)) continue;
            let offset = start + index + segment.trimEnd().length;
            for (const node of nodes) {
              if (offset <= node.length) {
                const range = root.ownerDocument.createRange();
                range.setStart(node, offset); range.collapse(true);
                results.push({text:segment, range, protagonist:true});
                break;
              }
              offset -= node.length;
            }
          }
          continue;
        }
        const range = root.ownerDocument.createRange();
        let offset = 0, begun = false;
        for (const node of nodes) {
          const next = offset + node.length;
          if (!begun && start < next) { range.setStart(node, start - offset); begun = true; }
          if (begun && end <= next) { range.setEnd(node, end - offset); break; }
          offset = next;
        }
        if (begun) {
          let adjacent = false;
          if (!allSpeakers && previous && !previous.trailingNarration) {
            const gap = root.ownerDocument.createRange();
            gap.setStartAfter(previous.line); gap.setEndBefore(line);
            const between = gap.cloneContents();
            // The stored narration remains visible. TTS skips it, just as the
            // host's speech projection does when numbering playable runs.
            if (pure) between.querySelectorAll('.xyuno-narration').forEach(node => node.remove());
            adjacent = !between.textContent?.trim() && !between.querySelector('.xyuno-message,.xyuno-narration,.xyuno-scene,.xyuno-status,img,audio,video,hr');
          }
          // A silent block cannot donate its leading position to the next
          // spoken run, nor be read just because it follows real words.
          adjacent = adjacent && /[\p{L}\p{N}]/u.test(value) && /[\p{L}\p{N}]/u.test(results.at(-1)?.text || '');
          if (adjacent) {
            const last = results[results.length - 1];
            last.text += '\n' + value;
            last.range.setEnd(range.endContainer, range.endOffset);
          } else results.push({ text: value, range, protagonist: !!((!multiCharacter || lineSpeaker && speaker) && matchesSpeaker(lineSpeaker, speaker)) });
          previous = { line, speaker: lineSpeaker, trailingNarration };
        }
      }
    }
  }
  return results;
}

export function dialogueLines(text: string, speaker = '', semantic = true, pureChat = false, multiCharacter = false, allSpeakers = false) {
  const root = document.createElement('div'); root.className = 'xyuno-prose';
  if (pureChat) root.dataset.xyunoPureChat = 'true';
  if (multiCharacter) root.dataset.xyunoMultiCharacter = 'true';
  const spoken = pureChat ? normalizePureChatReply(text, { enabled: true, stageEnabled: true }) : text;
  root.innerHTML = renderProse(spoken,
    { semantic, character: speaker, multiCharacter });
  return dialogueRanges(root, speaker, isProtagonistSpeaker, allSpeakers);
}

export function dialogueTexts(text: string, speaker = '', semantic = true, speechOnly = true, pureChat = false, multiCharacter = false, allSpeakers = false) {
  return dialogueLines(text, speaker, semantic, pureChat, multiCharacter, allSpeakers).map(item => item.text).filter(text => !speechOnly || /[\p{L}\p{N}]/u.test(text));
}

/** Platform controls only. This function also runs in an opaque author frame;
 * no credentials, message HTML or executable action payloads cross the bridge. */
export function mountMessageInteraction(root: HTMLElement, options: {
  os: boolean; open: boolean; speaker: string; text?: string; enabled?: boolean; speech?: boolean | 'all';
}, toggle: () => void, activate?: () => void, speak?: (index: number) => void, findRanges = dialogueRanges) {
  const doc = root.ownerDocument;
  // Keep the full-width state bar outside the author's bubble. Only its
  // native summary is positioned at a reserved inline slot after the dialogue.
  const details = root.querySelector<HTMLDetailsElement>('.xyuno-after-collapsed');
  const summary = details?.querySelector<HTMLElement>(':scope > summary');
  const lastMessage = [...root.querySelectorAll<HTMLElement>('.xyuno-prose message')].at(-1);
  let afterAnchor: HTMLElement | undefined, afterObserver: ResizeObserver | undefined;
  const positionAfter = () => {
    if (!afterAnchor || !summary || !details) return;
    const slot = afterAnchor.getBoundingClientRect(), box = details.getBoundingClientRect();
    summary.style.left = `${slot.left - box.left}px`;
    summary.style.top = `${slot.top - box.top}px`;
    summary.style.right = 'auto';
  };
  if (summary && lastMessage) {
    afterAnchor = doc.createElement('span');
    afterAnchor.className = 'xyuno-after-anchor';
    afterAnchor.setAttribute('aria-hidden', 'true');
    afterAnchor.style.cssText = 'display:inline-block;width:24px;height:24px;vertical-align:middle';
    lastMessage.append(afterAnchor);
    afterObserver = new ResizeObserver(positionAfter);
    afterObserver.observe(root); afterObserver.observe(lastMessage);
    details!.addEventListener('toggle', positionAfter);
    void doc.fonts.ready.then(positionAfter);
    positionAfter();
  }
  let button: HTMLButtonElement | undefined;
  let panel: HTMLElement | undefined;
  let showOsNodes: ((show: boolean) => void) | undefined;
  let expandedBubble: HTMLElement | null = null;
  const view = doc.defaultView;
  let viewportWidth = 0;
  const capSize = (value: string, limit: string, fallback: string) => {
    const cap = `min(${value}, ${limit})`;
    if (CSS.supports('inline-size', cap)) return cap;
    const intrinsic = `calc-size(${value}, min(size, 78%))`;
    return CSS.supports('inline-size', intrinsic) ? intrinsic : fallback;
  };
  const measureLimits = () => {
    if (!expandedBubble || !view) return;
    // Read the original cascade, including the author's media queries. Percentages
    // and calc() stay relative to the containing block while the note is open.
    expandedBubble.classList.remove('xyuno-os-expanded');
    const styles = view.getComputedStyle(expandedBubble);
    const max = capSize(styles.maxInlineSize, '78%', '78%');
    const min = capSize(styles.minInlineSize, max, '0px');
    expandedBubble.style.setProperty('--xyuno-os-max', max);
    expandedBubble.style.setProperty('--xyuno-os-min', min);
    expandedBubble.classList.add('xyuno-os-expanded');
    viewportWidth = view.innerWidth;
  };
  const resize = () => { if (view?.innerWidth !== viewportWidth) measureLimits(); };
  const setExpandedBubble = (bubble: HTMLElement | null) => {
    if (expandedBubble === bubble) return;
    if (expandedBubble) {
      view?.removeEventListener('resize', resize);
      expandedBubble.classList.remove('xyuno-os-expanded');
      expandedBubble.style.removeProperty('--xyuno-os-max');
      expandedBubble.style.removeProperty('--xyuno-os-min');
    }
    expandedBubble = bubble;
    if (bubble) { measureLimits(); view?.addEventListener('resize', resize); }
  };
  const wrappers: HTMLElement[] = [], controls: HTMLElement[] = [];
  const speechButtons: { index: number; button: HTMLButtonElement }[] = [];
  const sentences = options.speech ? findRanges(root, options.speaker, undefined, options.speech === 'all') : [];
  const candidates = options.os ? findRanges(root, options.speaker, undefined, false, true) : [];
  let hash = 2166136261;
  for (const candidate of candidates)
    for (const char of candidate.text) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  const osSentence = candidates[(hash >>> 0) % candidates.length];
  const spoken = sentences.filter(item => /[\p{L}\p{N}]/u.test(item.text));
  if (osSentence) sentences.push(osSentence);
  // Work backwards so inserting a later anchor preserves earlier offsets.
  for (let index = sentences.length - 1; index >= 0; index--) {
    const { range } = sentences[index];
    const speechIndex = spoken.indexOf(sentences[index]);
    const tail = range.cloneRange(); tail.collapse(false);
    if (options.os && sentences[index] === osSentence) {
      const sentence = doc.createElement('span'); sentence.className = 'xyuno-sentence';
      const end = range.cloneRange(); end.collapse(false); wrappers.push(sentence);
      const area = doc.createElement('span'); area.className = 'xyuno-sentence-controls xyuno-os-area';
      sentence.append(area); controls.push(area);
      button = doc.createElement('button');
      button.type = 'button'; button.className = 'xyuno-os-toggle';
      const dot = doc.createElement('span'); dot.className = 'xyuno-os-dot'; button.append(dot);
      button.addEventListener('click', event => { event.stopPropagation(); toggle(); });
      panel = doc.createElement('span'); panel.className = 'xyuno-os-panel xyuno-inner-os-panel';
      panel.setAttribute('role', 'note'); panel.setAttribute('aria-label', '内心 OS');
      const aside = doc.createElement('span');
      aside.className = 'xyuno-message-aside';
      aside.textContent = options.text || '';
      panel.append(aside);
      area.append(button);
      // Keep the dot at the last word, but the note outside inline emphasis.
      // Appending to the actual bubble avoids inheriting bold/italic text and
      // prevents a nested paragraph from stretching the whole note.
      const note = panel;
      showOsNodes = show => {
        if (!show) { note.remove(); sentence.remove(); return; }
        if (sentence.parentNode) return;
        end.insertNode(sentence);
        // In the host a quoted paragraph inside a message shares its bubble
        // and must not receive a second width limit when the note expands.
        const owner = sentence.closest<HTMLElement>('.xyuno-message, .xyuno-dialogue:not(.conversation-entries .xyuno-message *)');
        (owner || sentence).append(note);
      };
    }
    if (options.speech && speak && speechIndex >= 0) {
      const area = doc.createElement('span'); area.className = 'xyuno-sentence-controls xyuno-speech-end';
      const highlighted = tail.endContainer.parentElement?.closest('.xyuno-opening-dialogue');
      if (highlighted) highlighted.after(area);
      else tail.insertNode(area);
      controls.push(area);
      const audio = doc.createElement('button'); audio.type = 'button'; audio.className = 'xyuno-speech-toggle';
      audio.setAttribute('aria-label', `播放第${speechIndex + 1}句台词`); audio.title = '播放这句台词';
      const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
      const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M11 5 6 9H3v6h3l5 4V5Z');
      svg.append(path);
      for (const [index, d] of ['M15 8a6 6 0 0 1 0 8', 'M18 5a10 10 0 0 1 0 14'].entries()) {
        const wave = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        wave.setAttribute('d', d); wave.setAttribute('class', 'xyuno-speech-wave'); wave.style.animationDelay = `${index * .18}s`; svg.append(wave);
      }
      audio.append(svg); area.append(audio);
      audio.addEventListener('click', event => { event.stopPropagation(); if (event.isTrusted) speak(speechIndex); });
      speechButtons.push({ index: speechIndex, button: audio });
    }
  }
  const speech = (index = -1, state = '') => speechButtons.forEach(item => {
    const selected = item.index === index;
    item.button.dataset.state = selected ? state : '';
    item.button.setAttribute('aria-busy', String(selected && state === 'loading'));
    item.button.setAttribute('aria-label', selected && (state === 'playing' || state === 'loading') ? `停止第${item.index + 1}句台词` : `播放第${item.index + 1}句台词`);
  });
  const update = (open: boolean, state: { text?: string; enabled?: boolean } = options) => {
    showOsNodes?.(state.enabled !== false && !!state.text);
    button?.setAttribute('aria-expanded', String(open));
    button?.setAttribute('aria-label', open ? '收起内心 OS' : '展开内心 OS');
    if (panel) {
      if (panel.firstElementChild) panel.firstElementChild.textContent = state.text || '';
      panel.hidden = !open || !state.text;
      setExpandedBubble(panel.hidden ? null : panel.parentElement?.closest<HTMLElement>('.xyuno-message,.xyuno-dialogue') || null);
    }
    if (button) button.closest<HTMLElement>('.xyuno-sentence')!.hidden = state.enabled === false || !state.text;
  };
  update(options.open);
  const click = (event: Event) => {
    const target = event.target as Element | null;
    if (!activate || target?.closest('button,a,input,textarea,select,summary,audio,video,[role="button"],.xyuno-os-area,.xyuno-os-panel') || doc.getSelection()?.toString()) return;
    activate();
  };
  root.addEventListener('click', click);
  return { update, speech, dispose: () => { setExpandedBubble(null); afterObserver?.disconnect(); details?.removeEventListener('toggle', positionAfter); afterAnchor?.remove(); afterAnchor = undefined; summary?.style.removeProperty('left'); summary?.style.removeProperty('top'); summary?.style.removeProperty('right'); controls.forEach(el => el.remove()); panel?.remove(); wrappers.forEach(el => el.replaceWith(...el.childNodes)); root.removeEventListener('click', click); } };
}

export function messageInteractionScript(nonce: string, channel: string, options: { os: boolean; open: boolean; speaker: string; text?: string; enabled?: boolean; speech?: boolean | 'all' }, live = false) {
  const encoded = JSON.stringify(options).replace(/</g, '\\u003c');
  return `<script nonce="${nonce}">((parent)=>document.addEventListener('DOMContentLoaded',()=>{
    const root=document.querySelector('[data-card-root]');if(!root)return;
    const send=(type,data={})=>parent.postMessage({channel:${JSON.stringify(channel)},type,...data},'*');
    const mount=(options)=>(${mountMessageInteraction.toString()})(root,options,()=>send('toggle-os'),()=>send('message-activate'),index=>send('speak-sentence',{index}),(root,speaker,_,all,ends)=>(${dialogueRanges.toString()})(root,speaker,${isProtagonistSpeaker.toString()},all,ends));
    let control=${live ? 'null' : 'mount('+encoded+')'};
    let osContent={text:'',enabled:false}, expanded=false;
    ${live ? `root.addEventListener('xyuno-before-reply',()=>{control?.dispose();control=null});
    root.addEventListener('xyuno-final-reply',e=>{control=mount({... ${encoded},speech:e.detail.speech});control.update(expanded,osContent)});` : ''}
    addEventListener('message',e=>{
      if(e.source!==parent||e.data?.channel!==${JSON.stringify(channel)})return;
      if(e.data.type==='os-content')osContent={text:typeof e.data.text==='string'?e.data.text:'',enabled:e.data.enabled===true};
      else if(e.data.type==='os-state'&&typeof e.data.expanded==='boolean')expanded=e.data.expanded;
      else return;
      control?.update(expanded,osContent);
    });
    addEventListener('message',e=>{if(e.source===parent&&e.data?.channel===${JSON.stringify(channel)}&&e.data.type==='speech-state')control?.speech(e.data.index,e.data.state)});
  },{once:true}))(window.parent);</script>`;
}
