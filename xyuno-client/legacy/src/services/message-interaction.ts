import { renderProse, isProtagonistSpeaker } from '../../shared/semantic-prose.mjs';

// The same segmentation runs against trusted rendered prose in the host and
// inside frames. Frames send indices only; their authored text is never trusted
// as a speech request by the host.
export function dialogueRanges(root: HTMLElement, speaker: string, matchesSpeaker = isProtagonistSpeaker) {
  const prose = root.matches('.xyuno-prose') ? root : root.querySelector<HTMLElement>('.xyuno-prose');
  if (!prose) return [];
  const messages = [...prose.querySelectorAll<HTMLElement>('.xyuno-message')]
    .filter(line => matchesSpeaker(line.getAttribute('speaker') || '', speaker));
  const legacy = [...prose.querySelectorAll<HTMLElement>('.xyuno-dialogue')]
    .filter(line => !line.closest('.xyuno-message,.xyuno-narration,.xyuno-scene,.xyuno-status'));
  const results: { text: string; range: Range }[] = [];
  let previous: { line: HTMLElement; speaker: string; trailingNarration: boolean } | undefined;
  for (const line of [...messages, ...legacy].sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1)) {
    for (const block of [line]) {
      const walker = root.ownerDocument.createTreeWalker(block, 4);
      const nodes: Text[] = [];
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (!node.parentElement?.closest('.xyuno-speaker,.xyuno-mini-avatar,.xyuno-default-avatar,button,.xyuno-os-area,.xyuno-os-panel')) nodes.push(node);
      }
      const text = nodes.map(node => node.data).join('');
      let from = 0, to = text.length;
      let lineSpeaker = speaker || line.getAttribute('speaker') || ''; // Accepted short/full names describe one protagonist.
      let trailingNarration = false;
      if (line.classList.contains('xyuno-dialogue')) {
        const named = text.match(/^\s*([^：:\n“「『"]{1,30})[：:]\s*/);
        if (named) {
          if (!matchesSpeaker(named[1], speaker)) continue;
          lineSpeaker = speaker || named[1].trim();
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
      // Punctuation is a pause, not a new speech control. Adjacent dialogue
      // blocks also form one run unless narration or another speaker intervenes.
      {
        const value = text.slice(from, to).trim();
        if (!value) continue;
        const start = from + text.slice(from, to).indexOf(value), end = start + value.length;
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
          if (previous && !previous.trailingNarration && previous.speaker === lineSpeaker) {
            const gap = root.ownerDocument.createRange();
            gap.setStartAfter(previous.line); gap.setEndBefore(line);
            const between = gap.cloneContents();
            adjacent = !between.textContent?.trim() && !between.querySelector('.xyuno-message,.xyuno-narration,.xyuno-scene,.xyuno-status,img,audio,video,hr');
          }
          // A silent block cannot donate its leading position to the next
          // spoken run, nor be read just because it follows real words.
          adjacent = adjacent && /[\p{L}\p{N}]/u.test(value) && /[\p{L}\p{N}]/u.test(results.at(-1)?.text || '');
          if (adjacent) {
            const last = results[results.length - 1];
            last.text += '\n' + value;
            last.range.setEnd(range.endContainer, range.endOffset);
          } else results.push({ text: value, range });
          previous = { line, speaker: lineSpeaker, trailingNarration };
        }
      }
    }
  }
  return results;
}

export function dialogueTexts(text: string, speaker = '', semantic = true, speechOnly = true, pureChat = false) {
  const root = document.createElement('div'); root.className = 'xyuno-prose';
  root.innerHTML = renderProse(text, { semantic });
  return dialogueRanges(root, speaker).map(item => pureChat
    ? item.text.replace(/（[^（）\r\n]{0,120}）|\([^()\r\n]{0,120}\)/g, '').trim()
    : item.text).filter(text => !speechOnly || /[\p{L}\p{N}]/u.test(text));
}

/** Platform controls only. This function also runs in an opaque author frame;
 * no credentials, message HTML or executable action payloads cross the bridge. */
export function mountMessageInteraction(root: HTMLElement, options: {
  os: boolean; open: boolean; speaker: string; text?: string; enabled?: boolean; speech?: boolean;
}, toggle: () => void, activate?: () => void, speak?: (index: number) => void, findRanges = dialogueRanges) {
  const doc = root.ownerDocument;
  let button: HTMLButtonElement | undefined;
  let panel: HTMLElement | undefined;
  const wrappers: HTMLElement[] = [], controls: HTMLElement[] = [];
  const leadingSpaces: { node: Text; text: string }[] = [];
  const speechButtons: { index: number; button: HTMLButtonElement }[] = [];
  const sentences = options.os || options.speech ? findRanges(root, options.speaker) : [];
  // Speech skips silence/punctuation; OS still anchors to the actual last dialogue.
  const spoken = sentences.filter(item => /[\p{L}\p{N}]/u.test(item.text));
  // Work backwards so inserting a later anchor preserves earlier offsets.
  for (let index = sentences.length - 1; index >= 0; index--) {
    const { range } = sentences[index];
    const speechIndex = spoken.indexOf(sentences[index]);
    // Separate start/end anchors preserve authored paragraphs and emphasis:
    // speech precedes the dialogue; OS stays after its final words.
    // Leading model whitespace must not become a visible space before the
    // speech icon. Restore it when controls are disposed; stored text is intact.
    if (options.speech && speak && speechIndex >= 0 && range.startContainer.nodeType === 3) {
      const node = range.startContainer as Text, prefix = node.data.slice(0, range.startOffset);
      if (prefix && /^\s+$/.test(prefix)) { leadingSpaces.push({ node, text: prefix }); node.deleteData(0, prefix.length); }
    }
    const start = range.cloneRange(); start.collapse(true);
    if (options.os && index === sentences.length - 1) {
      const sentence = doc.createElement('span'); sentence.className = 'xyuno-sentence';
      const end = range.cloneRange(); end.collapse(false); end.insertNode(sentence); wrappers.push(sentence);
      const area = doc.createElement('span'); area.className = 'xyuno-sentence-controls xyuno-os-area';
      sentence.append(area); controls.push(area);
      button = doc.createElement('button');
      button.type = 'button'; button.className = 'xyuno-os-toggle';
      const dot = doc.createElement('span'); dot.className = 'xyuno-os-dot'; button.append(dot);
      button.addEventListener('click', event => { event.stopPropagation(); toggle(); });
      panel = doc.createElement('span'); panel.className = 'xyuno-os-panel';
      panel.setAttribute('role', 'note'); panel.setAttribute('aria-label', '内心 OS');
      panel.textContent = options.text || '';
      area.append(button);
      // Keep the dot at the last word, but the note outside inline emphasis.
      // Appending to the actual bubble avoids inheriting bold/italic text and
      // prevents a nested paragraph from stretching the whole note.
      const owner = sentence.closest<HTMLElement>('.xyuno-message,.xyuno-dialogue');
      (owner || sentence).append(panel);
    }
    if (options.speech && speak && speechIndex >= 0) {
      const area = doc.createElement('span'); area.className = 'xyuno-sentence-controls xyuno-speech-start';
      start.insertNode(area); controls.push(area);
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
    button?.setAttribute('aria-expanded', String(open));
    button?.setAttribute('aria-label', open ? '收起内心 OS' : '展开内心 OS');
    if (panel) {
      panel.textContent = state.text || '';
      panel.hidden = !open || !state.text;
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
  return { update, speech, dispose: () => { controls.forEach(el => el.remove()); panel?.remove(); wrappers.forEach(el => el.replaceWith(...el.childNodes)); leadingSpaces.forEach(({node,text}) => node.insertData(0,text)); root.removeEventListener('click', click); } };
}

export function messageInteractionScript(nonce: string, channel: string, options: { os: boolean; open: boolean; speaker: string; text?: string; enabled?: boolean; speech?: boolean }) {
  const encoded = JSON.stringify(options).replace(/</g, '\\u003c');
  return `<script nonce="${nonce}">document.addEventListener('DOMContentLoaded',()=>{
    const root=document.querySelector('[data-card-root]');if(!root)return;
    const send=(type,data={})=>parent.postMessage({channel:${JSON.stringify(channel)},type,...data},'*');
    const control=(${mountMessageInteraction.toString()})(root,${encoded},()=>send('toggle-os'),()=>send('message-activate'),index=>send('speak-sentence',{index}),(root,speaker)=>(${dialogueRanges.toString()})(root,speaker,${isProtagonistSpeaker.toString()}));
    addEventListener('message',e=>{if(e.source===parent&&e.data?.channel===${JSON.stringify(channel)}&&e.data.type==='os-state'&&typeof e.data.open==='boolean')control.update(e.data.open,{text:typeof e.data.text==='string'?e.data.text:'',enabled:e.data.enabled===true})});
    addEventListener('message',e=>{if(e.source===parent&&e.data?.channel===${JSON.stringify(channel)}&&e.data.type==='speech-state')control.speech(e.data.index,e.data.state)});
  },{once:true});</script>`;
}
