import { SelectControl } from '@xinyuzhou/admin-ui';
import { Checkbox } from '@/components/ui/checkbox';
import { useEffect, useId, useRef, useState } from 'react';
import { AdminClient, ApiError, display, type RecordValue } from '@/api/client';
import { GuardedDialog } from '@/components/shared/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
export type Field = {
    key: string;
    label: string;
    kind?: 'number' | 'json' | 'list' | 'boolean' | 'password' | 'select' | 'file' | 'url' | 'textarea' | 'csv' | 'scopes' | 'choices';
    initial?: unknown;
    options?: string[];
    optionLabels?: Record<string, string>;
    required?: boolean;
    locked?: boolean;
    disabled?: boolean;
    description?: string;
};
export type Command = {
    title: string;
    wide?: boolean;
    themeClassName?: string;
    hint?: string;
    successMessage?: string;
    fields?: Field[];
    resolveFields?: (values: RecordValue) => Field[];
    changeValues?: (values: RecordValue, key: string, value: unknown) => RecordValue;
    confirm?: string;
    path: string;
    patch?: boolean;
    payload: (values: RecordValue, operation: string) => RecordValue;
    resolvePath?: (body: RecordValue) => string;
    bodyOmit?: string[];
    refreshOnConflict?: boolean;
    proofPath?: string;
    poll?: string;
    audio?: boolean;
    upload?: boolean;
};
export class CommandFieldError extends Error {
    constructor(readonly key: string, message: string, readonly related: string[] = []) {
        super(message);
    }
}
function valueOf(field: Field) {
    if (field.kind === 'scopes' || field.kind === 'choices')
        return Array.isArray(field.initial) ? field.initial : [];
    if (field.kind === 'json')
        return JSON.stringify(field.initial ?? {}, null, 2);
    if (field.kind === 'list')
        return Array.isArray(field.initial) ? field.initial.join('\n') : '';
    if (field.kind === 'boolean')
        return field.initial !== false;
    return String(field.initial ?? '');
}
function parsed(fields: Field[], raw: RecordValue) {
    const v = { ...raw };
    for (const f of fields) {
        if (f.kind === 'json') {
            let obj: unknown;
            try {
                obj = JSON.parse(String(v[f.key] || '{}'));
            }
            catch {
                throw new CommandFieldError(f.key, '请输入有效的 JSON 对象，请检查引号和逗号。');
            }
            if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
                throw new CommandFieldError(f.key, '请输入 JSON 对象，例如 {}。');
            }
            v[f.key] = obj;
        }
        if (f.kind === 'number')
            v[f.key] = Number(v[f.key]);
        if (f.kind === 'list')
            v[f.key] = String(v[f.key]).split(/[\s,，]+/).filter(Boolean);
    }
    return v;
}
const canonical = (v: unknown): string => v && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => [k, canonical(n)])) : Array.isArray(v) ? JSON.stringify(v.map(canonical)) : JSON.stringify(v);
type CommandControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
function nativeError(control: CommandControl) {
    if (control.validity.valueMissing)
        return '请填写或选择此项。';
    if (control.validity.typeMismatch && control.type === 'url')
        return '请输入完整的 URL，例如 https://example.com/audio.wav。';
    return control.validationMessage;
}
function CommandField({ field, value, id, error, change, choose }: {
    field: Field;
    value: unknown;
    id: string;
    error?: string;
    change: (value: unknown) => void;
    choose: (file: File | null) => void;
}) {
    const { key, label, kind, required } = field;
    const props = {
        id, name: key, disabled: field.disabled, 'aria-describedby': error ? id + '-error' : undefined,
        'aria-invalid': error ? true : undefined,
    };
    let control;
    switch (kind) {
        case 'choices': {
            const selected = (Array.isArray(value) ? value : []) as string[];
            control = <div className="flex flex-wrap gap-3">{field.options?.map(option => <label key={option} className="flex items-center gap-2"><Checkbox disabled={field.disabled} checked={selected.includes(option)} onCheckedChange={checked => change(checked === true ? [...selected, option] : selected.filter(item => item !== option))}/>{field.optionLabels?.[option] ?? option}</label>)}</div>;
            break;
        }
        case 'scopes': {
            const rows = (Array.isArray(value) ? value : []) as RecordValue[];
            const update = (index: number, key: string, next: unknown) => change(rows.map((row, i) => i === index ? { ...row, [key]: next } : row));
            control = <div className="grid gap-3">{rows.map((row, index) => <fieldset key={index} className="grid gap-2 rounded border p-3"><legend>租户授权 {index + 1}</legend>{[['tenant_id', '租户 ID'], ['configuration_ids', '配置 ID'], ['node_ids', '节点 ID'], ['capabilities', '授权能力']].map(([key, title]) => <label key={key}>{title}<Input aria-label={title + ' ' + (index + 1)} required={key === 'tenant_id' || key === 'node_ids'} value={Array.isArray(row[key]) ? row[key].join(', ') : String(row[key] ?? '')} onChange={e => update(index, key, key === 'tenant_id' ? e.target.value : e.target.value.split(/[\s,，]+/).filter(Boolean))}/></label>)}<Button type="button" variant="outline" onClick={() => change(rows.filter((_, i) => i !== index))}>删除租户授权 {index + 1}</Button></fieldset>)}<Button type="button" variant="outline" onClick={() => change([...rows, { tenant_id: '', configuration_ids: [], node_ids: [], capabilities: [] }])}>添加租户授权</Button><p className="text-sm">配置、节点和能力用逗号分隔；发布前至少授权一个租户及明确节点。</p></div>;
            break;
        }
        case 'boolean':
            control = <Checkbox {...props} checked={Boolean(value)} onCheckedChange={e => change((e === true))}/>;
            break;
        case 'select':
            control = <SelectControl {...props} className="rounded-md border bg-background p-2 aria-invalid:border-destructive" required={required} value={String(value)} onValueChange={e => change(e)}>
        {field.options?.map(option => <option key={option} value={option}>{field.optionLabels?.[option] ?? option}</option>)}
      </SelectControl>;
            break;
        case 'file':
        case 'csv':
            control = <Input {...props} type="file" required={kind === 'csv'} accept={kind === 'csv' ? '.csv' : '.wav,.mp3,.m4a'} onChange={e => choose(e.target.files?.[0] ?? null)}/>;
            break;
        case 'json':
        case 'textarea':
        case 'list':
            control = <Textarea {...props} value={String(value)} required={required} onChange={e => change(e.target.value)}/>;
            break;
        default:
            control = <Input {...props} readOnly={field.locked} required={required} type={kind || 'text'} autoComplete="off" min={kind === 'number' ? 0 : undefined} value={String(value)} onChange={e => change(e.target.value)}/>;
    }
    const stacked = kind === 'json';
    return <div className={`admin-form-field${stacked ? ' admin-form-field--stacked' : ''}`}>
    <label htmlFor={id} className="font-medium">{label}{required && <span aria-hidden="true" className="ms-1 text-destructive">*</span>}</label>
    <div className={`admin-form-control${kind === 'boolean' ? ' flex min-h-9 items-center' : ' grid gap-1.5'}`}>
      {control}
      {field.description && <p className="text-sm text-muted-foreground">{field.description}</p>}
      {error && <p id={id + '-error'} className="text-sm text-destructive">{error}</p>}
    </div>
  </div>;
}
export function CommandDialog({ command: c, client, onClose, onSaved }: {
    command: Command;
    client: AdminClient;
    onClose: () => void;
    onSaved: () => void;
}) {
    const fields = c.fields ?? [];
    const formId = useId();
    const form = useRef<HTMLFormElement>(null);
    const [nativeErrors, setNativeErrors] = useState<Record<string, string>>({});
    const [fieldError, setFieldError] = useState<CommandFieldError | null>(null);
    useEffect(() => {
        if (fieldError)
            (form.current?.elements.namedItem(fieldError.key) as CommandControl | null)?.focus();
    }, [fieldError]);
    const [initial] = useState(() => Object.fromEntries(fields.map(f => [f.key, valueOf(f)])));
    const [conflict, setConflict] = useState(false);
    const [values, setValues] = useState<RecordValue>(initial), [confirmation, setConfirmation] = useState('');
    const [file, setFile] = useState<File | null>(null), [error, setError] = useState(''), [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false), [unknown, setUnknown] = useState(false), [done, setDone] = useState(false), [audio, setAudio] = useState('');
    const [operation] = useState(() => crypto.randomUUID());
    const job = useRef(''), lock = useRef(false), controller = useRef(new AbortController());
    useEffect(() => { controller.current = new AbortController(); return () => controller.current.abort(); }, []);
    useEffect(() => () => { if (audio)
        URL.revokeObjectURL(audio); }, [audio]);
    let dirty = !!file;
    try {
        dirty ||= canonical(c.payload(parsed(fields, values), operation)) !== canonical(c.payload(parsed(fields, initial), operation));
    }
    catch {
        dirty ||= canonical(initial) !== canonical(values);
    }
    async function submit(check = false) {
        if (lock.current || !check && (unknown || done))
            return;
        lock.current = true;
        setBusy(true);
        setError('');
        const signal = controller.current.signal;
        let accepted = false, terminal = false;
        try {
            let result: RecordValue;
            if (check && job.current)
                result = await client.request(c.poll + '?job_id=' + encodeURIComponent(job.current), undefined, signal);
            else if (check && c.proofPath)
                result = await client.request(c.proofPath + encodeURIComponent(operation), undefined, signal);
            else if (check) {
                // Journal reads never replay the original mutation.
                const technical = client.base === '/control-api';
                const audit = await client.request(technical ? '/actions?limit=200' : '/audit', undefined, signal);
                const found = Array.isArray(audit.items) && audit.items.find(r => r.id === operation || r.operation_id === operation || technical && String(r.action_id).endsWith(':' + operation));
                if (!found && audit.has_more === true)
                    throw Error('审计列表只覆盖最近的 ' + (audit.items as unknown[]).length + ' 条记录，未找到该操作，请到审计记录页按日期查询。');
                if (!found || !['completed', 'failed'].includes(found.status))
                    throw Error('尚无已确认的操作结果，请稍后核实。');
                result = found;
            }
            else {
                const body = c.payload(parsed(fields, values), operation);
                let path = c.resolvePath?.(body) ?? c.path;
                for (const key of c.bodyOmit ?? []) delete body[key];
                if (c.poll?.startsWith('/voices'))
                    job.current = operation;
                if (fields.some(f => f.kind === 'csv')) {
                    if (!file || file.size > 128000)
                        throw new CommandFieldError('csv', '请选择 128 KB 以内的 UTF-8 CSV 账单。');
                    body.csv = await file.text();
                }
                if (c.upload) {
                    if (!!file === !!body.audio_file_url) {
                        const hasFileField = fields.some(f => f.kind === 'file');
                        throw new CommandFieldError('audio_file_url', hasFileField ? '请选择音频文件或填写音频 URL，二选一。' : '请填写公网音频 URL。', ['file']);
                    }
                    if (file) {
                        if (!file.size || file.size > 5 * 1024 * 1024 || !/[.](wav|mp3|m4a)$/i.test(file.name))
                            throw new CommandFieldError('file', '请选择非空且不超过 5 MiB 的 WAV、MP3 或 M4A 文件。');
                        path = '/voices/upload?' + new URLSearchParams({ operation_id: operation, name: String(body.name), model: String(body.model), filename: file.name });
                    }
                }
                result = await client.request(path, c.upload && file ? file : body, signal, { method: c.patch ? 'PATCH' : 'POST', idempotency: operation });
            }
            accepted = true;
            let state = result.job as RecordValue | undefined;
            while (state && c.poll && ['running', 'queued', 'pending'].includes(String(state.state))) {
                job.current = String(state.id);
                setMessage(display(state.message) + ' · ' + job.current);
                await new Promise(resolve => setTimeout(resolve, 1000));
                signal.throwIfAborted();
                result = await client.request(c.poll + '?job_id=' + encodeURIComponent(job.current), undefined, signal);
                state = result.job as RecordValue | undefined;
            }
            const outcome = String(state?.state ?? result.status ?? 'completed');
            const proof = result.reconciliation as RecordValue | undefined;
            setMessage(display(proof?.message ?? state?.message ?? (result.result as RecordValue)?.message ?? result.message ?? (outcome === 'completed' ? c.successMessage ?? outcome : outcome)));
            if (!proof && ['uncertain', 'running', 'pending_reconcile'].includes(outcome)) {
                setUnknown(true);
                return;
            }
            terminal = true;
            setUnknown(false);
            setDone(true);
            onSaved();
            if (c.audio && state?.state === 'completed') {
                job.current = String(state.id);
                const blob = await client.request<Blob>('/voices/preview/audio?job_id=' + encodeURIComponent(job.current), undefined, signal, { format: 'audio' });
                if (!signal.aborted)
                    setAudio(URL.createObjectURL(blob));
            }
        }
        catch (e) {
            if (signal.aborted)
                return;
            if (e instanceof CommandFieldError) {
                setFieldError(e);
                return;
            }
            setError((e as Error).message);
            if (c.refreshOnConflict && e instanceof ApiError && e.status === 409) { setConflict(true); setError(e.message + ' 请关闭并刷新后核对最新修订，再重新操作。'); }
            if ((accepted && !terminal) || (!check && e instanceof ApiError && e.uncertain) || check)
                setUnknown(true);
        }
        finally {
            lock.current = false;
            if (!signal.aborted)
                setBusy(false);
        }
    }
    const frozen = busy || unknown || done || conflict;
    function clearIssue(key: string) {
        if (nativeErrors[key])
            setNativeErrors(current => {
                const next = { ...current };
                delete next[key];
                return next;
            });
        if (fieldError && (fieldError.key === key || fieldError.related.includes(key)))
            setFieldError(null);
    }
    function renderField(field: Field) {
        const key = field.key;
        return <CommandField key={key} field={field} id={formId + '-' + key} value={values[key]} error={nativeErrors[key] || (fieldError?.key === key ? fieldError.message : undefined)} change={value => { clearIssue(key); setValues(current => c.changeValues?.(current, key, value) ?? ({ ...current, [key]: value })); }} choose={next => { clearIssue(key); setFile(next); }}/>;
    }
    const audioSource = (field: Field) => c.upload && (field.kind === 'file' || field.key === 'audio_file_url');
    const sourceFields = fields.filter(audioSource);
    return <GuardedDialog wide={c.wide} themeClassName={c.themeClassName} title={c.title} description={c.hint} onClose={onClose} dirty={!done && dirty} busy={busy || unknown} footer={unknown ? <Button disabled={busy} onClick={() => void submit(true)}>核实原操作</Button> : done ? <Button onClick={onClose}>完成</Button> : <Button disabled={busy || conflict || !!c.confirm && confirmation !== c.confirm} form={formId} type="submit">{busy ? '处理中…' : '确认提交'}</Button>}>
    <form id={formId} ref={form} className="admin-form grid gap-4" onInvalid={e => {
            const control = e.target as CommandControl;
            const message = nativeError(control);
            setNativeErrors(current => ({ ...current, [control.name]: message }));
        }} onSubmit={e => { e.preventDefault(); void submit(); }}>
      <fieldset disabled={frozen} className="grid min-w-0 gap-4">
        {(c.resolveFields?.(values) ?? fields).filter(field => !audioSource(field)).map(renderField)}
        {sourceFields.length > 0 && <fieldset className="admin-form grid min-w-0 gap-3 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">音频来源</legend>
          {sourceFields.length > 1 && <p className="text-sm text-muted-foreground">上传本地文件或填写公网地址，选择一种方式即可。</p>}
          {sourceFields.map(renderField)}
        </fieldset>}
        {c.confirm && <label className="admin-form-field border-t pt-3"><span className="font-medium">输入 {c.confirm} 确认</span><span className="admin-form-control grid gap-1.5"><Input value={confirmation} onChange={e => setConfirmation(e.target.value)}/>
        </span></label>}
      </fieldset>
      {message && <p role="status" className="rounded-md bg-muted p-3 text-sm">{message}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {unknown && <div role="status" className="grid gap-1 rounded-md border p-3 text-sm">
        <strong>结果待核实</strong>
        <p>请点「核实原操作」查询这次提交的结果。</p>
        <p className="break-all text-muted-foreground">原操作编号 <code>{operation}</code></p>
        {job.current && <p className="break-all text-muted-foreground">任务编号 <code>{job.current}</code></p>}
      </div>}
      {audio && <audio controls src={audio}/>}
    </form></GuardedDialog>;
}
