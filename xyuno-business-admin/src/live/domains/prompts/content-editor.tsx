import { useEffect, useMemo, useRef, useState } from 'react';
import { SelectControl } from '@xinyuzhou/admin-ui';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { GripVertical } from './grip-vertical';
import { PromptBodyEditor } from './body-editor';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { validatePrompt, renderPrompt, type PromptIssue } from '../../../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/prompt-config.mjs';
import { promptFieldLabel } from './field-labels';
import { moveSection, newSection, newVariable, parseExample, type PromptContent, type PromptSection, type PromptVariable } from './editor-model';

const sources = { admin: '管理员配置', user_profile: '用户资料', user_input: '用户本次输入' };

const types = { text: '文本', long_text: '长文本', number: '数字', boolean: '布尔值', text_list: '文本列表' };
export type SampleValues = Partial<Record<PromptVariable['source'], Record<string, unknown>>>;
export function PromptPreview({ content, values, onValues, download, readAccess,initialFormat='markdown',initialMode='template',onOptionsChange, contentIssues = [], context = 'preview', busy = false }: {
  busy?: boolean;
  context?: 'preview' | 'export';
  contentIssues?: PromptIssue[];
  content: PromptContent; values: SampleValues; onValues: (values: SampleValues) => void;
  readAccess?: () => void;
  initialFormat?:'markdown'|'xml';initialMode?:'template'|'filled';onOptionsChange?:(format:'markdown'|'xml',mode:'template'|'filled')=>void;
  published?: boolean; download?: (format: 'markdown' | 'xml', mode: 'template' | 'filled') => void;
}) {
  const [format, setFormat] = useState<'markdown' | 'xml'>(initialFormat);
  const [mode, setMode] = useState<'template' | 'filled'>(initialMode);
  const rawValues = () => Object.fromEntries(content.variables.filter(v => Object.hasOwn(values[v.source] ?? {}, v.name)).map(v => {
    const value = values[v.source]?.[v.name];
    return [v.id, typeof value === 'string' ? value : JSON.stringify(value)];
  }));
  const [raw, setRaw] = useState<Record<string, string>>(rawValues);
  const lastValues = useRef(values);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (lastValues.current === values) return;
    lastValues.current = values;
    setRaw(rawValues()); setErrors({});
  }, [values]);
  function updateValues(next: SampleValues) { lastValues.current = next; onValues(next); }
  const rendered = useMemo(() => renderPrompt(content, { format, mode, values }), [content, format, mode, values]);
  const previewIssues = rendered.issues.filter(issue => !contentIssues.some(existing => existing.path === issue.path && existing.message === issue.message && existing.severity === issue.severity));
  const invalid = rendered.issues.some(i => i.severity === 'error') || (mode === 'filled' && Object.values(errors).some(Boolean));
  const exporting = context === 'export';
  const showValues = !exporting || mode === 'filled';
  const controls = <div className="admin-form grid gap-3">
    <label className="admin-form-field"><span>{exporting ? '导出格式' : '输出格式'}</span><SelectControl disabled={busy} aria-label={exporting ? '导出格式' : '输出格式'} className="w-full min-w-0" value={format} onValueChange={v => {setFormat(v as typeof format);onOptionsChange?.(v as typeof format,mode);}}><option value="markdown">Markdown</option><option value="xml">XML</option></SelectControl></label>
    <label className="admin-form-field"><span>{exporting ? '导出方式' : '预览模式'}</span><SelectControl disabled={busy} aria-label={exporting ? '导出方式' : '预览模式'} className="w-full min-w-0" value={mode} onValueChange={v => {setMode(v as typeof mode);onOptionsChange?.(format,v as typeof mode);}}><option value="template">{exporting ? '保留变量（模板）' : '模板（保留变量）'}</option><option value="filled">{exporting ? '替换变量（填值）' : '填值结果'}</option></SelectControl></label>
  </div>;
  return <div className="prompt-preview grid min-w-0 content-start gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">{exporting ? '导出设置' : '提示词预览'}</h3>{showValues && <Button size="sm" variant="outline" disabled={busy} onClick={() => { updateValues({}); setRaw({}); setErrors({}); }}>{exporting ? '清空本次变量值' : '清空示例值'}</Button>}</div>
    {exporting && controls}
    {showValues && <details open={exporting || undefined}><summary className="cursor-pointer text-sm">{exporting ? '本次导出变量值' : '示例变量'}（{content.variables.length}）</summary><p className="mt-2 text-xs text-muted-foreground">{exporting ? '仅用于本次导出。' : '仅用于预览。'}列表使用 JSON 数组，数字和布尔值使用 JSON 值。</p><div className="admin-form mt-3 grid gap-3">
      {content.variables.map(v => <label key={v.id} className="admin-form-field"><span>{v.label || v.name || '未命名变量'} · {sources[v.source]} · {types[v.type]}{v.required ? '（必填）' : ''}</span>
        <span className="grid min-w-0 gap-1"><Textarea disabled={busy} aria-label={`${exporting ? '导出变量' : '示例'} ${v.name}`} rows={2} value={raw[v.id] ?? ''} placeholder={v.defaultValue === undefined ? (exporting ? '未提供值，使用默认值' : '未提供示例，使用默认值') : `默认值：${JSON.stringify(v.defaultValue)}`} onChange={e => {
          const next = e.target.value; setRaw(p => ({ ...p, [v.id]: next }));
          const scoped = { ...values[v.source] };
          try { scoped[v.name] = parseExample(v, next); updateValues({ ...values, [v.source]: scoped }); setErrors(p => ({ ...p, [v.id]: '' })); }
          catch { scoped[v.name] = next; updateValues({ ...values, [v.source]: scoped }); setErrors(p => ({ ...p, [v.id]: exporting ? '请输入合法 JSON 值；无效变量值不能用于导出。' : '请输入合法 JSON 值；非法示例不会用于下载。' })); }
        }} /><span className="flex items-center gap-2 text-xs text-muted-foreground">{Object.hasOwn(values[v.source] ?? {}, v.name) ? (exporting ? '已提供本次导出值' : '已提供显式示例') : (exporting ? '未提供本次导出值' : '未提供示例')}<Button size="sm" variant="link" disabled={busy} onClick={e => { e.preventDefault(); const scoped = { ...values[v.source] }; delete scoped[v.name]; updateValues({ ...values, [v.source]: scoped }); setRaw(p => ({ ...p, [v.id]: '' })); setErrors(p => ({ ...p, [v.id]: '' })); }}>使用默认值</Button></span>{errors[v.id] && <span role="alert" className="text-destructive">{errors[v.id]}</span>}</span>
      </label>)}
    </div></details>}
    {!exporting && controls}

    <pre tabIndex={0} aria-label="提示词源码预览" className="max-h-[32rem] min-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 text-xs">{rendered.text}</pre>
    {previewIssues.length > 0 && <ul className="grid gap-1 text-xs" aria-label="预览校验">{previewIssues.map((i, n) => <li key={n} className={i.severity === 'error' ? 'text-destructive' : 'text-muted-foreground'}>{promptFieldLabel(i.path, content)}：{i.message}<details className="text-xs text-muted-foreground"><summary>字段路径</summary><code className="break-all">{i.path}</code></details></li>)}</ul>}
    {readAccess && <Button variant="outline" disabled={busy} onClick={readAccess}>第三方读取说明</Button>}
    {download && <Button variant="outline" disabled={busy || invalid} onClick={() => download(format, mode)}>{busy ? '正在导出…' : `下载${mode === 'template' ? '模板文件' : exporting ? '填值文件' : '示例填值文件'}`}</Button>}
    {busy && <p role="status" className="text-sm text-muted-foreground">正在生成并下载文件…</p>}
  </div>;
}

export function ContentEditor({ content, onChange, readOnly, values, onValues }: { content: PromptContent; onChange: (content: PromptContent) => void; readOnly: boolean; values: SampleValues; onValues: (v: SampleValues) => void }) {
  const [tab, setTabValue] = useState('sections');
  const [previewMounted, setPreviewMounted] = useState(false);
  function setTab(next: string) { if (next === 'preview') setPreviewMounted(true); setTabValue(next); }
  const [selected, setSelected] = useState(content.sections[0]?.id ?? '');
  const [dragged, setDragged] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const body = useRef<HTMLTextAreaElement>(null);
  const current = content.sections.find(s => s.id === selected) ?? content.sections[0];
  const issues = validatePrompt(content);
  const referencedNames = [...new Set(Array.from(current?.body.matchAll(/\{\{([^{}]+)\}\}/g) ?? [], match => match[1]))];
  function updateSection(patch: Partial<PromptSection>, id = current?.id) { onChange({ ...content, sections: content.sections.map(s => s.id === id ? { ...s, ...patch } : s) }); }
  function addSection(index = content.sections.length) {
    const section = newSection();
    const sections = [...content.sections]; sections.splice(index, 0, section);
    onChange({ ...content, sections }); locate(section.id);
  }
  function insertVariable(name: string) {
    if (!current) return;
    const start = body.current?.selectionStart ?? current.body.length, end = body.current?.selectionEnd ?? start;
    const token = `{{${name}}}`; updateSection({ body: current.body.slice(0, start) + token + current.body.slice(end) });
    requestAnimationFrame(() => { body.current?.focus(); body.current?.setSelectionRange(start + token.length, start + token.length); });
  }
  function locate(id: string, offset?: number) { setSelected(id); setTab('sections'); requestAnimationFrame(() => { body.current?.focus(); if (offset !== undefined) body.current?.setSelectionRange(offset, offset); }); }
  return <Tabs value={tab} onValueChange={setTab} className="grid gap-4"><TabsList aria-label="编辑内容" className="prompt-tabs">{[['sections', '段落编辑'], ['variables', '变量定义'], ['config', '配套配置'], ['preview', '完整预览']].map(([id, label]) => <TabsTrigger key={id} value={id} className="prompt-tab">{label}</TabsTrigger>)}</TabsList>
    <TabsContent value="sections"><div className="prompt-columns">
      <section className="prompt-canvas" aria-label="段落编辑与创建">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">提示词段落</h3><span className="text-xs text-muted-foreground">点击正文直接编辑 · 右上角手柄拖动排序</span></div>
        <div className="prompt-document">
          <ol>{content.sections.map((s, index) => <li key={s.id} className={`prompt-section ${current?.id === s.id ? 'prompt-section-selected' : ''} ${dragged === s.id ? 'prompt-section-dragging' : ''}`}
            onClick={() => setSelected(s.id)}
            onDragOver={e => { if (!readOnly && dragged) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
            onDrop={e => { if (!readOnly && dragged) { e.preventDefault(); onChange(moveSection(content, dragged, index)); setDragged(''); } }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" aria-label={`编辑段落 ${s.title || '未命名段落'}`} aria-pressed={current?.id === s.id} className="min-w-0 flex-1 break-words text-start text-sm font-medium focus-visible:outline-2" onClick={() => locate(s.id)}>{index + 1}. {s.title || '未命名段落'}{!s.enabled && '（停用）'}</button>
              <div className="flex shrink-0 items-center gap-1">
                <Button size="sm" variant="ghost" disabled={readOnly || index === 0} aria-label={`上移 ${s.title}`} onClick={() => { setSelected(s.id); onChange(moveSection(content, s.id, index - 1)); }}>上移</Button>
                <Button size="sm" variant="ghost" disabled={readOnly || index === content.sections.length - 1} aria-label={`下移 ${s.title}`} onClick={() => { setSelected(s.id); onChange(moveSection(content, s.id, index + 1)); }}>下移</Button>
                <Button size="icon" variant="ghost" className="prompt-drag-handle" disabled={readOnly} draggable={!readOnly} aria-label={`拖动排序 ${s.title}`} title="拖动调整顺序，也可使用上移、下移按钮"
                  onDragStart={e => { setSelected(s.id); setDragged(s.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.id); }} onDragEnd={() => setDragged('')}><GripVertical aria-hidden="true" /></Button>
              </div>
            </div>
            <PromptBodyEditor inputRef={current?.id === s.id ? body : undefined} label={`段落正文 ${s.title || '未命名段落'}`} readOnly={readOnly} value={s.body} variables={content.variables} onFocus={() => setSelected(s.id)} onChange={value => updateSection({ body: value }, s.id)} />
            {index < content.sections.length - 1 && <div className="prompt-insert-section"><Button size="sm" variant="ghost" disabled={readOnly} aria-label={`在第 ${index + 1} 段后插入段落`} onClick={e => { e.stopPropagation(); addSection(index + 1); }}>在此插入段落</Button></div>}
          </li>)}</ol>
          {!content.sections.length && <p className="p-8 text-center text-sm text-muted-foreground">添加第一个段落，开始编写提示词。</p>}
          <div className="prompt-add-section"><Button variant="outline" disabled={readOnly} onClick={() => addSection()}>添加段落</Button></div>
        </div>
        <Collapsible open={previewOpen} onOpenChange={setPreviewOpen} className="grid gap-3">
          <CollapsibleTrigger asChild><Button variant="ghost" className="justify-between"><span>完整预览</span><span className="text-xs text-muted-foreground">{previewOpen ? '收起预览' : '展开预览'}</span></Button></CollapsibleTrigger>
          <CollapsibleContent><PromptPreview content={content} contentIssues={issues} values={values} onValues={onValues} /></CollapsibleContent>
        </Collapsible>
      </section>
      <aside className="prompt-properties" aria-label="段落属性"><h3 className="font-medium">段落属性</h3>
        {current ? <>
          <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
            <label className="grid gap-1 text-sm">段落标题<Input value={current.title} onChange={e => updateSection({ title: e.target.value })} /></label>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={current.enabled} onCheckedChange={v => updateSection({ enabled: v === true })} />启用段落</label>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={current.includeTitle} onCheckedChange={v => updateSection({ includeTitle: v === true })} />输出标题</label>
            <label className="grid gap-1 text-sm">标题层级<SelectControl aria-label="标题层级" disabled={!current.includeTitle} value={String(current.headingLevel)} onValueChange={v => updateSection({ headingLevel: Number(v) })}>{[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n} 级标题</option>)}</SelectControl></label>
            <SelectControl aria-label="插入已声明变量" value="" onValueChange={insertVariable}><option value="">插入变量…</option>{content.variables.filter(v => v.name).map(v => <option key={v.id} value={v.name}>{v.label || v.name} · {v.name}</option>)}</SelectControl>
            <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => { const copy = { ...current, id: crypto.randomUUID(), title: current.title + ' 副本' }; onChange({ ...content, sections: [...content.sections, copy] }); locate(copy.id); }}>复制段落</Button><Button variant="destructive" onClick={() => { const index = content.sections.findIndex(s => s.id === current.id); const sections = content.sections.filter(s => s.id !== current.id); onChange({ ...content, sections }); setSelected(sections[Math.min(index, sections.length - 1)]?.id ?? ''); }}>删除段落</Button></div>
          </fieldset>
          <section className="grid gap-3 border-t pt-4" aria-label="当前段落引用变量"><h4 className="text-sm font-medium">当前段落引用（{referencedNames.length}）</h4>
            {referencedNames.length ? <ul className="grid gap-2">{referencedNames.map(name => { const variable = content.variables.find(v => v.name === name); return <li key={name} className="rounded-md border p-3 text-xs"><code className="break-all">{'{{' + name + '}}'}</code>{variable ? <><p className="mt-1">{variable.label || variable.name} · {sources[variable.source]} · {types[variable.type]}{variable.required && ' · 必填'}</p>{variable.description && <p className="mt-1 text-muted-foreground">{variable.description}</p>}</> : <p className="mt-1 text-destructive">未声明的变量，请在变量定义中添加。</p>}</li>; })}</ul> : <p className="text-xs text-muted-foreground">本段尚未引用变量，可从上方插入。</p>}
            <Button size="sm" variant="link" className="justify-self-start px-0" onClick={() => setTab('variables')}>管理共享变量定义</Button>
          </section>
        </> : <p className="text-sm text-muted-foreground">添加或选择段落后设置属性。</p>}
      </aside>
    </div></TabsContent>
    <TabsContent value="preview" forceMount className="data-[state=inactive]:hidden">{previewMounted && <div className="prompt-column"><PromptPreview content={content} contentIssues={issues} values={values} onValues={onValues} /></div>}</TabsContent>
    <TabsContent value="variables" forceMount className="data-[state=inactive]:hidden"><div className="grid gap-4"><Button className="justify-self-start" variant="outline" disabled={readOnly} onClick={() => onChange({ ...content, variables: [...content.variables, newVariable()] })}>新增变量</Button>{content.variables.map(v => <VariableEditor key={v.id} variable={v} readOnly={readOnly} update={patch => onChange({ ...content, variables: content.variables.map(n => n.id === v.id ? { ...n, ...patch } : n) })} remove={() => onChange({ ...content, variables: content.variables.filter(n => n.id !== v.id) })} references={content.sections.filter(s => s.body.includes(`{{${v.name}}}`))} locate={locate} />)}</div></TabsContent>
    <TabsContent value="config"><div className="admin-form grid gap-4"><label className="admin-form-field"><span>配套 JSON 配置<span className="block text-xs text-muted-foreground">只接受对象，不执行、不下发，不支持变量替换。</span></span><Textarea className="min-h-80 font-mono" readOnly={readOnly} value={content.configText} onChange={e => onChange({ ...content, configText: e.target.value })} /></label><details><summary>只读配置预览</summary><pre tabIndex={0} className="overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{prettyJSON(content.configText)}</pre></details></div></TabsContent>
    <div className="text-sm">{issues.length > 0 && <h3 className="font-medium">校验问题（{issues.length}）</h3>}{issues.length ? <ul className="mt-2 grid gap-1">{issues.map((i, index) => <li key={index} className={i.severity === 'error' ? 'text-destructive' : 'text-muted-foreground'}>{promptFieldLabel(i.path, content)}：{i.message}{(() => { const match = /^sections\.(\d+)\.body(?::(\d+))?/.exec(i.path); const section = match && content.sections[Number(match[1])]; return section ? <Button size="sm" variant="link" onClick={() => locate(section.id, match?.[2] ? Number(match[2]) : undefined)}>定位段落</Button> : null; })()}<details className="text-xs text-muted-foreground"><summary>字段路径</summary><code className="break-all">{i.path}</code></details></li>)}</ul> : null}</div>
  </Tabs>;
}
function prettyJSON(text: string) { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return 'JSON 格式无效，请修正后查看。'; } }
function VariableEditor({ variable: v, update, remove, readOnly, references, locate }: { variable: PromptVariable; update: (patch: Partial<PromptVariable>) => void; remove: () => void; readOnly: boolean; references: PromptSection[]; locate: (id: string) => void }) {
  const textDefault = v.type === 'text' || v.type === 'long_text';
  const [rawDefault, setRawDefault] = useState(v.defaultValue === undefined ? '' : textDefault && typeof v.defaultValue === 'string' ? v.defaultValue : JSON.stringify(v.defaultValue));
  const [error, setError] = useState('');
  const lastDefault = useRef(v.defaultValue);
  useEffect(() => {
    if (Object.is(lastDefault.current, v.defaultValue)) return;
    lastDefault.current = v.defaultValue;
    setRawDefault(v.defaultValue === undefined ? '' : typeof v.defaultValue === 'string' ? v.defaultValue : JSON.stringify(v.defaultValue));
    setError('');
  }, [v.defaultValue]);
  function updateDefault(value: unknown) { lastDefault.current = value; update({ defaultValue: value }); }
  return <section className="admin-form rounded-xl border bg-card p-4"><fieldset disabled={readOnly} className="grid gap-3">
    <h3 className="font-medium">{v.label || v.name || '新变量'}</h3>
    {([['name', '变量名称'], ['label', '显示名称'], ['group', '分组'], ['description', '说明']] as const).map(([key, label]) => <label key={key} className="admin-form-field"><span>{label}</span><Input value={v[key]} onChange={e => update({ [key]: e.target.value })} /></label>)}
    <label className="admin-form-field"><span>变量类型</span><SelectControl value={v.type} onValueChange={type => { update({ type: type as PromptVariable['type'] }); setRawDefault(v.defaultValue === undefined ? '' : (type === 'text' || type === 'long_text') && typeof v.defaultValue === 'string' ? v.defaultValue : JSON.stringify(v.defaultValue)); }}>{Object.entries(types).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</SelectControl></label>
    <label className="admin-form-field"><span>变量来源</span><SelectControl value={v.source} onValueChange={source => update({ source: source as PromptVariable['source'] })}>{Object.entries(sources).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</SelectControl></label>
    <label className="admin-form-field"><span>必填</span><Checkbox checked={v.required} onCheckedChange={required => update({ required: required === true })} /></label>
    <label className="admin-form-field"><span>默认值{textDefault ? '（纯文本）' : '（JSON）'}<span className="block text-xs text-muted-foreground">{textDefault ? '直接输入文本；留空表示无默认值。' : '数字、布尔值或文本数组；留空表示无默认值。'}</span></span><span className="grid gap-1"><Textarea value={rawDefault} onChange={e => { const text = e.target.value; setRawDefault(text); try { updateDefault(text === '' ? undefined : textDefault ? text : JSON.parse(text)); setError(''); } catch { updateDefault(text); setError('默认值不是合法 JSON；已保留原输入，请修正。'); } }} />{error && <span role="alert" className="text-xs text-destructive">{error}</span>}</span></label>
    {([['maxLength', '最长字符数'], ['maxItems', '最多列表项数']] as const).map(([key, label]) => <label className="admin-form-field" key={key}><span>{label}</span><Input type="number" min="1" step="1" value={v[key] ?? ''} onChange={e => update({ [key]: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>)}
    <Button variant="destructive" className="justify-self-start" onClick={remove}>删除变量</Button>
  </fieldset><div className="mt-3 flex flex-wrap items-center gap-2 text-sm"><span>引用段落：</span>{references.length ? references.map(s => <Button key={s.id} size="sm" variant="link" onClick={() => locate(s.id)}>{s.title || '未命名段落'}</Button>) : <span className="text-muted-foreground">尚未引用</span>}</div></section>;
}
