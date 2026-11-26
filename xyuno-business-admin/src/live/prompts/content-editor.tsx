import { useMemo, useRef, useState } from 'react';
import { SelectControl } from '@xinyuzhou/admin-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { validatePrompt, renderPrompt } from '../../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/prompt-config.mjs';
import { moveSection, newSection, newVariable, parseExample, type PromptContent, type PromptSection, type PromptVariable } from './editor-model';

const sources = { admin: '管理员配置', user_profile: '用户资料', user_input: '用户本次输入' };
const types = { text: '文本', long_text: '长文本', number: '数字', boolean: '布尔值', text_list: '文本列表' };
export type SampleValues = Partial<Record<PromptVariable['source'], Record<string, unknown>>>;
export function PromptPreview({ content, values, onValues, published, download }: {
  content: PromptContent; values: SampleValues; onValues: (values: SampleValues) => void;
  published?: boolean; download?: (format: 'markdown' | 'xml', mode: 'template' | 'filled') => void;
}) {
  const [format, setFormat] = useState<'markdown' | 'xml'>('markdown');
  const [mode, setMode] = useState<'template' | 'filled'>('template');
  const [raw, setRaw] = useState<Record<string, string>>(() => Object.fromEntries(content.variables.filter(v => Object.hasOwn(values[v.source] ?? {}, v.name)).map(v => [v.id, v.type === 'text' || v.type === 'long_text' ? String(values[v.source]?.[v.name]) : JSON.stringify(values[v.source]?.[v.name])])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const rendered = useMemo(() => renderPrompt(content, { format, mode, values }), [content, format, mode, values]);
  const invalid = rendered.issues.some(i => i.severity === 'error') || (mode === 'filled' && Object.values(errors).some(Boolean));
  return <div className="prompt-preview grid min-w-0 content-start gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">临时示例与源码预览</h3><Button size="sm" variant="outline" onClick={() => { onValues({}); setRaw({}); setErrors({}); }}>清空示例值</Button></div>
    <p className="text-xs text-muted-foreground">示例仅供当前预览，不保存为正式变量值。列表使用 JSON 数组，数字和布尔值使用 JSON 值。</p>
    <details><summary className="cursor-pointer text-sm">填写示例变量（{content.variables.length}）</summary><div className="mt-3 grid gap-3">
      {content.variables.map(v => <label key={v.id} className="grid gap-1 text-sm"><span>{v.label || v.name || '未命名变量'} · {sources[v.source]} · {types[v.type]}{v.required ? '（必填）' : ''}</span>
        <Textarea aria-label={`示例 ${v.name}`} rows={2} value={raw[v.id] ?? ''} placeholder={v.defaultValue === undefined ? '未提供示例，使用默认值' : `默认值：${JSON.stringify(v.defaultValue)}`} onChange={e => {
          const next = e.target.value; setRaw(p => ({ ...p, [v.id]: next }));
          const scoped = { ...values[v.source] };
          try { scoped[v.name] = parseExample(v, next); onValues({ ...values, [v.source]: scoped }); setErrors(p => ({ ...p, [v.id]: '' })); }
          catch { scoped[v.name] = next; onValues({ ...values, [v.source]: scoped }); setErrors(p => ({ ...p, [v.id]: '请输入合法 JSON 值；非法示例不会用于下载。' })); }
        }} /><span className="flex items-center gap-2 text-xs text-muted-foreground">{Object.hasOwn(values[v.source] ?? {}, v.name) ? '已提供显式示例' : '未提供示例'}<Button size="sm" variant="link" onClick={e => { e.preventDefault(); const scoped = { ...values[v.source] }; delete scoped[v.name]; onValues({ ...values, [v.source]: scoped }); setRaw(p => ({ ...p, [v.id]: '' })); setErrors(p => ({ ...p, [v.id]: '' })); }}>使用默认值</Button></span>{errors[v.id] && <span role="alert" className="text-destructive">{errors[v.id]}</span>}
      </label>)}
    </div></details>
    <div className="flex flex-wrap gap-2"><SelectControl aria-label="输出格式" value={format} onValueChange={v => setFormat(v as typeof format)}><option value="markdown">Markdown</option><option value="xml">XML</option></SelectControl>
      <SelectControl aria-label="预览模式" value={mode} onValueChange={v => setMode(v as typeof mode)}><option value="template">模板（保留变量）</option><option value="filled">填值结果</option></SelectControl></div>
    <p className="text-xs text-muted-foreground">{rendered.text.length} 字符 · 只显示源码，不执行 HTML。{published ? '下载来自此已发布版本。' : '草稿仅预览，发布版本后可下载。'}</p>
    <pre tabIndex={0} aria-label="提示词源码预览" className="max-h-[32rem] min-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 text-xs">{rendered.text}</pre>
    {rendered.issues.length > 0 && <ul className="grid gap-1 text-xs" aria-label="预览校验">{rendered.issues.map((i, n) => <li key={n} className={i.severity === 'error' ? 'text-destructive' : 'text-muted-foreground'}>{i.path}：{i.message}</li>)}</ul>}
    {download && <Button variant="outline" disabled={invalid} onClick={() => download(format, mode)}>下载{mode === 'template' ? '模板文件' : '示例填值文件'}</Button>}
  </div>;
}

export function ContentEditor({ content, onChange, readOnly, values, onValues }: { content: PromptContent; onChange: (content: PromptContent) => void; readOnly: boolean; values: SampleValues; onValues: (v: SampleValues) => void }) {
  const [tab, setTab] = useState('sections');
  const [selected, setSelected] = useState(content.sections[0]?.id ?? '');
  const [dragged, setDragged] = useState('');
  const body = useRef<HTMLTextAreaElement>(null);
  const current = content.sections.find(s => s.id === selected) ?? content.sections[0];
  const issues = validatePrompt(content);
  function updateSection(patch: Partial<PromptSection>) { if (current) onChange({ ...content, sections: content.sections.map(s => s.id === current.id ? { ...s, ...patch } : s) }); }
  function insertVariable(name: string) {
    if (!current) return;
    const start = body.current?.selectionStart ?? current.body.length, end = body.current?.selectionEnd ?? start;
    const token = `{{${name}}}`; updateSection({ body: current.body.slice(0, start) + token + current.body.slice(end) });
    requestAnimationFrame(() => { body.current?.focus(); body.current?.setSelectionRange(start + token.length, start + token.length); });
  }
  function locate(id: string, offset?: number) { setSelected(id); setTab('sections'); requestAnimationFrame(() => { body.current?.focus(); if (offset !== undefined) body.current?.setSelectionRange(offset, offset); }); }
  return <div className="grid gap-4">
    <div role="tablist" aria-label="编辑内容" className="flex flex-wrap gap-2">{[['sections', '段落编辑'], ['variables', '变量定义'], ['config', '配套配置'], ['preview', '完整预览']].map(([id, label]) => <Button key={id} role="tab" aria-selected={tab === id} variant={tab === id ? 'default' : 'outline'} onClick={() => setTab(id)}>{label}</Button>)}</div>
    {tab === 'sections' && <div className="prompt-columns">
      <section className="prompt-column prompt-canvas" aria-label="段落编辑与创建">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-medium">提示词段落</h3><p className="text-xs text-muted-foreground">点击段落编写正文，右侧设置属性。拖动或使用顺序按钮调整位置。</p></div><Button variant="outline" disabled={readOnly} onClick={() => { const section = newSection(); onChange({ ...content, sections: [...content.sections, section] }); setSelected(section.id); }}>添加段落</Button></div>
        <ol className="grid gap-3">{content.sections.map((s, index) => <li key={s.id} draggable={!readOnly && current?.id !== s.id} onDragEnd={() => setDragged('')} onDragStart={e => { setDragged(s.id); e.dataTransfer.setData('text/plain', s.id); }} onDragOver={e => { if (!readOnly) e.preventDefault(); }} onDrop={e => { e.preventDefault(); if (!readOnly && dragged) onChange(moveSection(content, dragged, index)); setDragged(''); }} className={`prompt-section ${current?.id === s.id ? 'prompt-section-selected' : ''}`} onClick={() => setSelected(s.id)}>
          <div className="flex flex-wrap items-center justify-between gap-2"><button type="button" aria-label={`编辑段落 ${s.title || '未命名段落'}`} aria-pressed={current?.id === s.id} className="min-w-0 flex-1 break-words text-start text-sm font-medium focus-visible:outline-2" onClick={() => setSelected(s.id)}>{index + 1}. {s.title || '未命名段落'}{!s.enabled && '（停用）'}</button><div className="flex shrink-0 gap-1"><Button size="sm" variant="ghost" disabled={readOnly || index === 0} aria-label={`上移 ${s.title}`} onClick={e => { e.stopPropagation(); onChange(moveSection(content, s.id, index - 1)); }}>上移</Button><Button size="sm" variant="ghost" disabled={readOnly || index === content.sections.length - 1} aria-label={`下移 ${s.title}`} onClick={e => { e.stopPropagation(); onChange(moveSection(content, s.id, index + 1)); }}>下移</Button></div></div>
          {current?.id === s.id && <fieldset disabled={readOnly} className="mt-3 grid min-w-0 gap-2"><label className="grid gap-1 text-sm">正文<Textarea ref={body} className="min-h-64 font-mono text-sm" value={s.body} onChange={e => updateSection({ body: e.target.value })} /></label><SelectControl aria-label="插入已声明变量" value="" onValueChange={insertVariable}><option value="">插入变量…</option>{content.variables.filter(v => v.name).map(v => <option key={v.id} value={v.name}>{v.label || v.name} · {v.name}</option>)}</SelectControl></fieldset>}
          <div className="prompt-section-preview"><p className="mb-2 text-xs text-muted-foreground">段落预览 · Markdown 源码{!s.enabled && ' · 当前停用，不参与输出'}</p><pre aria-label={`段落预览 ${s.title}`} className="whitespace-pre-wrap break-words text-sm">{renderPrompt({ ...content, sections: [{ ...s, enabled: true }] }, { format: 'markdown', mode: 'template' }).text || '尚未填写正文'}</pre></div>
        </li>)}</ol>{!content.sections.length && <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">添加第一个段落，开始编写提示词。</p>}
      </section>
      <aside className="prompt-column prompt-properties" aria-label="段落属性"><h3 className="font-medium">段落属性</h3>
        {current ? <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
          <p className="text-xs text-muted-foreground">正在编辑第 {content.sections.findIndex(s => s.id === current.id) + 1} 段</p>
          <label className="grid gap-1 text-sm">段落标题<Input value={current.title} onChange={e => updateSection({ title: e.target.value })} /></label>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={current.enabled} onCheckedChange={v => updateSection({ enabled: v === true })} />启用段落</label>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={current.includeTitle} onCheckedChange={v => updateSection({ includeTitle: v === true })} />输出标题</label>
          <label className="grid gap-1 text-sm">标题层级<SelectControl aria-label="标题层级" disabled={!current.includeTitle} value={String(current.headingLevel)} onValueChange={v => updateSection({ headingLevel: Number(v) })}>{[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n} 级标题</option>)}</SelectControl></label>
          <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => { const copy = { ...current, id: crypto.randomUUID(), title: current.title + ' 副本' }; onChange({ ...content, sections: [...content.sections, copy] }); setSelected(copy.id); }}>复制段落</Button><Button variant="outline" onClick={() => onChange({ ...content, sections: content.sections.filter(s => s.id !== current.id) })}>删除段落</Button></div>
        </fieldset> : <p className="text-sm text-muted-foreground">添加或选择段落后设置属性。</p>}
      </aside>
    </div>}
    {tab === 'preview' && <div className="prompt-column"><PromptPreview content={content} values={values} onValues={onValues} /></div>}
    {tab === 'variables' && <div className="grid gap-4"><Button className="justify-self-start" variant="outline" disabled={readOnly} onClick={() => onChange({ ...content, variables: [...content.variables, newVariable()] })}>新增变量</Button>{content.variables.map(v => <VariableEditor key={v.id} variable={v} readOnly={readOnly} update={patch => onChange({ ...content, variables: content.variables.map(n => n.id === v.id ? { ...n, ...patch } : n) })} remove={() => onChange({ ...content, variables: content.variables.filter(n => n.id !== v.id) })} references={content.sections.filter(s => s.body.includes(`{{${v.name}}}`))} locate={locate} />)}</div>}
    {tab === 'config' && <div className="admin-form grid gap-4"><label className="admin-form-field"><span>配套 JSON 配置<span className="block text-xs text-muted-foreground">只接受对象，不执行、不下发，不支持变量替换。</span></span><Textarea className="min-h-80 font-mono" readOnly={readOnly} value={content.configText} onChange={e => onChange({ ...content, configText: e.target.value })} /></label><details><summary>只读配置预览</summary><pre className="overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{prettyJSON(content.configText)}</pre></details></div>}
    <div className="rounded-md border p-3 text-sm"><h3 className="font-medium">草稿校验（{issues.length}）</h3><p className="text-xs text-muted-foreground">未完成内容可保存为草稿；错误须在发布前修正。</p>{issues.length ? <ul className="mt-2 grid gap-1">{issues.map((i, index) => <li key={index} className={i.severity === 'error' ? 'text-destructive' : 'text-muted-foreground'}>{i.path}：{i.message}{(() => { const match = /^sections\.(\d+)\.body(?::(\d+))?/.exec(i.path); const section = match && content.sections[Number(match[1])]; return section ? <Button size="sm" variant="link" onClick={() => locate(section.id, match?.[2] ? Number(match[2]) : undefined)}>定位段落</Button> : null; })()}</li>)}</ul> : <p className="mt-2">未发现问题。</p>}</div>
  </div>;
}
function prettyJSON(text: string) { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return 'JSON 格式无效，请修正后查看。'; } }
function VariableEditor({ variable: v, update, remove, readOnly, references, locate }: { variable: PromptVariable; update: (patch: Partial<PromptVariable>) => void; remove: () => void; readOnly: boolean; references: PromptSection[]; locate: (id: string) => void }) {
  const textDefault = v.type === 'text' || v.type === 'long_text';
  const [rawDefault, setRawDefault] = useState(v.defaultValue === undefined ? '' : textDefault && typeof v.defaultValue === 'string' ? v.defaultValue : JSON.stringify(v.defaultValue));
  const [error, setError] = useState('');
  return <section className="admin-form rounded-xl border bg-card p-4"><fieldset disabled={readOnly} className="grid gap-3">
    <h3 className="font-medium">{v.label || v.name || '新变量'}</h3>
    {([['name', '变量名称'], ['label', '显示名称'], ['group', '分组'], ['description', '说明']] as const).map(([key, label]) => <label key={key} className="admin-form-field"><span>{label}</span><Input value={v[key]} onChange={e => update({ [key]: e.target.value })} /></label>)}
    <label className="admin-form-field"><span>变量类型</span><SelectControl value={v.type} onValueChange={type => { update({ type: type as PromptVariable['type'] }); setRawDefault(v.defaultValue === undefined ? '' : (type === 'text' || type === 'long_text') && typeof v.defaultValue === 'string' ? v.defaultValue : JSON.stringify(v.defaultValue)); }}>{Object.entries(types).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</SelectControl></label>
    <label className="admin-form-field"><span>变量来源</span><SelectControl value={v.source} onValueChange={source => update({ source: source as PromptVariable['source'] })}>{Object.entries(sources).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</SelectControl></label>
    <label className="admin-form-field"><span>必填</span><Checkbox checked={v.required} onCheckedChange={required => update({ required: required === true })} /></label>
    <label className="admin-form-field"><span>默认值{textDefault ? '（纯文本）' : '（JSON）'}<span className="block text-xs text-muted-foreground">{textDefault ? '直接输入文本；留空表示无默认值。' : '数字、布尔值或文本数组；留空表示无默认值。'}</span></span><span className="grid gap-1"><Textarea value={rawDefault} onChange={e => { const text = e.target.value; setRawDefault(text); try { update({ defaultValue: text === '' ? undefined : textDefault ? text : JSON.parse(text) }); setError(''); } catch { update({ defaultValue: text }); setError('默认值不是合法 JSON；已保留原输入，请修正。'); } }} />{error && <span role="alert" className="text-xs text-destructive">{error}</span>}</span></label>
    {([['maxLength', '最长字符数'], ['maxItems', '最多列表项数']] as const).map(([key, label]) => <label className="admin-form-field" key={key}><span>{label}</span><Input type="number" min="1" step="1" value={v[key] ?? ''} onChange={e => update({ [key]: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>)}
    <Button variant="outline" className="justify-self-start" onClick={remove}>删除变量</Button>
  </fieldset><div className="mt-3 flex flex-wrap items-center gap-2 text-sm"><span>引用段落：</span>{references.length ? references.map(s => <Button key={s.id} size="sm" variant="link" onClick={() => locate(s.id)}>{s.title || '未命名段落'}</Button>) : <span className="text-muted-foreground">尚未引用</span>}</div></section>;
}
