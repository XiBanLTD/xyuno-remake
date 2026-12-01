import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { Textarea } from '@/components/ui/textarea';
import type { PromptVariable } from './editor-model';

// Keep the native textarea as the editing surface, including selection, undo and IME.
export function PromptBodyEditor({ value, onChange, variables, label, readOnly, onFocus, inputRef }: {
  value: string; onChange: (value: string) => void; variables: PromptVariable[]; label: string;
  readOnly: boolean; onFocus: () => void; inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const input = useRef<HTMLTextAreaElement>(null), highlight = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const dismissed = useRef('');
  const [query, setQuery] = useState<{ start: number; end: number; text: string } | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const candidates = query ? variables.filter(v => v.name && (v.name.toLowerCase().includes(query.text.toLowerCase()) || v.label.includes(query.text))) : [];
  const open = !readOnly && candidates.length > 0;
  useEffect(() => { list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [active, open]);
  function syncQuery(element: HTMLTextAreaElement) {
    if (dismissed.current === `${element.value}:${element.selectionStart}`) return;
    if (readOnly || composing.current || element.selectionStart !== element.selectionEnd) { setQuery(null); return; }
    const end = element.selectionStart;
    const match = /\{\{([^{}\s]*)$/.exec(element.value.slice(0, end));
    const next = match ? { start: end - match[0].length, end, text: match[1] } : null;
    if (next?.start !== query?.start || next?.end !== query?.end || next?.text !== query?.text) setActive(0);
    setQuery(next);
  }
  function accept(name: string) {
    if (!query || !input.current) return;
    const element = input.current;
    // Complete the whole token when editing inside an existing variable.
    const tail = /^[^{}\s]*\}\}/.exec(value.slice(query.end));
    const end = query.end + (tail?.[0].length ?? 0);
    const replacement = `{{${name}}}`;
    element.focus();
    element.setSelectionRange(query.start, end);
    // Browser editing preserves native undo; jsdom and unsupported browsers use
    // the controlled value path with the same selection result.
    if (typeof document.execCommand !== 'function' || !document.execCommand('insertText', false, replacement)) {
      onChange(value.slice(0, query.start) + replacement + value.slice(end));
    }
    const caret = query.start + replacement.length;
    dismissed.current = `${value.slice(0, query.start) + replacement + value.slice(end)}:${caret}`;
    setQuery(null);
    requestAnimationFrame(() => { element.focus(); element.setSelectionRange(caret, caret); setQuery(null); });
  }
  const names = new Set(variables.map(v => v.name));
  const pieces = value.split(/(\{\{[^{}]*\}\})/g);
  return <div className="prompt-body-editor mt-3">
    <div className="prompt-body-highlight" aria-hidden="true" ref={highlight}>{pieces.map((piece, index) => /^\{\{/.test(piece)
      ? <mark key={index} className={names.has(piece.slice(2, -2)) ? 'prompt-variable-known' : 'prompt-variable-unknown'}>{piece}</mark> : piece)}{'\n'}</div>
    <Textarea ref={element => { input.current = element; if (typeof inputRef === 'function') inputRef(element); else if (inputRef) inputRef.current = element; }}
      aria-label={label} aria-autocomplete="list" aria-controls={open ? listId : undefined} aria-expanded={open}
      aria-activedescendant={open ? `${listId}-${active}` : undefined}
      rows={3} className="prompt-section-body" readOnly={readOnly} value={value} spellCheck={false}
      placeholder="编写段落正文，输入 {{ 选择变量…"
      onFocus={onFocus} onBlur={() => setQuery(null)} onSelect={e => syncQuery(e.currentTarget)}
      onChange={e => { dismissed.current = ''; onChange(e.target.value); syncQuery(e.currentTarget); }}
      onScroll={e => { if (highlight.current) { highlight.current.scrollTop = e.currentTarget.scrollTop; highlight.current.scrollLeft = e.currentTarget.scrollLeft; } }}
      onCompositionStart={() => { composing.current = true; setQuery(null); }}
      onCompositionEnd={e => { composing.current = false; syncQuery(e.currentTarget); }}
      onKeyDown={e => {
        if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229 || !open) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismissed.current = `${e.currentTarget.value}:${e.currentTarget.selectionStart}`; setQuery(null); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive(index => (index + (e.key === 'ArrowDown' ? 1 : -1) + candidates.length) % candidates.length); }
        else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); accept(candidates[active].name); }
      }} />
    {open && <div className="prompt-variable-menu" onClick={e => e.stopPropagation()}>
      <div className="prompt-variable-menu-hint">↑ ↓ 选择 · Enter / Tab 插入 · Esc 关闭</div>
      <ul ref={list} id={listId} role="listbox" aria-label="变量补全">{candidates.map((v, index) => <li key={v.id} id={`${listId}-${index}`} role="option" aria-selected={index === active}>
        <button type="button" tabIndex={-1} className={index === active ? 'prompt-variable-option-active' : ''} onMouseDown={e => e.preventDefault()} onClick={() => accept(v.name)}><code>{`{{${v.name}}}`}</code><span>{v.label || v.name}</span></button>
      </li>)}</ul>
    </div>}
  </div>;
}
