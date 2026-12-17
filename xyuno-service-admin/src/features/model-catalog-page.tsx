import './model-catalog-page.css';
import { defaultStringifySearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useSession } from "@/api/session";
import type { RecordValue } from "@/api/client";
import { DeliveryPanel } from "./model-delivery-panel";
export { deliveryLabel } from "./model-delivery-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  type Command,
  type Field,
  CommandFieldError,
} from "./command-dialog";
import { modelPublicationCommands } from "./model-publications";

import { thinkingLevels, isTextOnlyModel } from '@xinyuzhou/contracts/model-thinking';
export const upstreamThinkingLevels = (value: unknown): string[] => [...thinkingLevels(String(value ?? ''))];
export function catalogDraftCommand(
  row?: RecordValue,
  providers: RecordValue[] = [],
): Command {
  const draft = (row?.draft ?? {}) as RecordValue;
  const fields: Field[] = [
    {
      key: "id",
      label: "公开模型 ID",
      required: true,
      initial: row?.id,
      locked: !!row,
    },
    ...[
      ["display_name", "显示名"],
      ["upstream_model", "上游模型"],
      ["pricing_ref", "售价版本引用"],
      ["guardrail_policy_ref", "防护策略引用"],
    ].map(([key, label]): Field => ({
      key,
      label,
      required: !["pricing_ref", "guardrail_policy_ref"].includes(key),
      initial: draft[key],
      description: key === "pricing_ref" ? "格式：price:模型ID:版本" : key === "guardrail_policy_ref" ? "填写已登记的策略引用。" : undefined,
    })),
    {
      key: "provider_id",
      label: "已登记供应商",
      kind: "select",
      required: true,
      initial: draft.provider_id,
      options: providers
        .filter((p) => Number(p.revision) > 0)
        .map((p) => String(p.id)),
    },
    {
      key: "context_tokens",
      label: "上下文上限",
      kind: "number",
      required: true,
      initial: draft.context_tokens ?? 8192,
    },
    {
      key: "output_tokens",
      label: "输出上限",
      kind: "number",
      required: true,
      initial: draft.output_tokens ?? 4096,
    },
    {
      key: "capabilities",
      label: "模型能力（每行一个）",
      description: "当前文本调用仅支持 text（纯文本），不支持图片、音频或视频。",
      kind: "list",
      initial: draft.capabilities ?? ["text"],
    },
    {
      key: "thinking_levels",
      label: "启用的思考档位",
      kind: "choices",
      options: upstreamThinkingLevels(draft.upstream_model),
      initial: draft.thinking_levels ?? [],
    },
    { key: "thinking_level", label: "默认思考档位", kind: "select", initial: draft.thinking_level ?? "", options: ["", ...((draft.thinking_levels ?? []) as string[])], optionLabels: { "": "不设置（不传思考参数）", none: "none（关闭思考）" } },
    { key: "reason", label: "变更原因", required: true },
    {
      key: "scopes",
      label: "租户授权",
      kind: "scopes",
      initial: draft.scopes ?? [],
    },
  ];
  return {
    title: row ? "编辑模型草稿" : "创建模型草稿",
    wide: true,
    themeClassName: "model-catalog-draft-dialog",
    refreshOnConflict: true,
    path:
      "/model-catalog/" + encodeURIComponent(String(row?.id ?? "")) + "/draft",
    fields,
    resolveFields: values => fields.map(field => field.key === 'thinking_levels' ? {
      ...field,
      options: upstreamThinkingLevels(values.upstream_model),
      disabled: !upstreamThinkingLevels(values.upstream_model).length,
      description: upstreamThinkingLevels(values.upstream_model).length
        ? '勾选可用档位；默认值从中选择。none 表示关闭思考。'
        : '此上游不支持思考档位。',
    } : field.key === 'thinking_level' ? { ...field, options: ['', ...(values.thinking_levels as string[])], disabled: !(values.thinking_levels as string[]).length } : field),
    changeValues: (values, key, value) => key === 'upstream_model'
      ? { ...values, [key]: value, thinking_levels: (values.thinking_levels as string[]).filter(level => upstreamThinkingLevels(value).includes(level)), thinking_level: upstreamThinkingLevels(value).includes(String(values.thinking_level)) ? values.thinking_level : '' }
      : key === 'thinking_levels' ? { ...values, [key]: value, thinking_level: (value as string[]).includes(String(values.thinking_level)) ? values.thinking_level : '' } : { ...values, [key]: value },
    resolvePath: (body) =>
      "/model-catalog/" +
      encodeURIComponent(String((body.model as RecordValue).id)) +
      "/draft",
    hint: "草稿保存后不生效；发布或恢复时核验售价与防护策略，失败原因见操作结果。发布后由节点拉取生效。",
    payload: (values) => {
      const scopes = values.scopes;
      if (!Array.isArray(scopes))
        throw new CommandFieldError("scopes", "授权范围必须是数组。");
      if (
        Number(values.output_tokens) >= Number(values.context_tokens) ||
        Number(values.context_tokens) < 2048 ||
        Number(values.context_tokens) > 2000000 ||
        Number(values.output_tokens) <= 0 ||
        !Number.isSafeInteger(values.context_tokens) ||
        !Number.isSafeInteger(values.output_tokens)
      )
        throw new CommandFieldError(
          "output_tokens",
          "请输入正整数，上下文须为 2048 至 2000000，输出须小于上下文。",
        );
      const provider = providers.find(
        (p) => p.id === values.provider_id && Number(p.revision) > 0,
      );
      if (!provider)
        throw new CommandFieldError("provider_id", "请选择已登记供应商。");
      const levels = values.thinking_levels ?? [];
      const supported = upstreamThinkingLevels(values.upstream_model);
      if (!Array.isArray(levels) || new Set(levels).size !== levels.length || levels.some(level => !supported.includes(String(level))))
        throw new CommandFieldError('thinking_levels', '请选择当前上游支持的思考档位。');
      const capabilities = values.capabilities ?? ['text'];
      if (isTextOnlyModel(String(values.upstream_model ?? '')) && (!Array.isArray(capabilities) || capabilities.length !== 1 || capabilities[0] !== 'text'))
        throw new CommandFieldError('capabilities', '当前仅支持纯文本能力 text。');
      if (values.thinking_level && (!levels.includes(values.thinking_level) || !supported.includes(String(values.thinking_level))))
        throw new CommandFieldError('thinking_level', '默认档位必须属于当前启用的思考档位。');
      const { reason, ...modelValues } = values;
      const model: RecordValue = {
        ...modelValues,
        capabilities,
        thinking_levels: levels,
        scopes,
        credential_ref: provider.credential_ref,
      };
      for (const key of ["pricing_ref", "guardrail_policy_ref", "thinking_level"])
        if (!model[key]) delete model[key];
      return { revision: row?.revision ?? 0, reason, model };
    },
  };
}
export function ModelCatalogPage() {
  const { platform, bootstrap, preview } = useSession();
  const [items, setItems] = useState<RecordValue[]>([]),
    [selected, setSelected] = useState<RecordValue | null>(null),
    [versions, setVersions] = useState<RecordValue[]>([]);
  const [draftHistory, setDraftHistory] = useState<RecordValue[]>([]);
  const [providers, setProviders] = useState<RecordValue[]>([]);
  const [providerError, setProviderError] = useState(""),
    [providerBusy, setProviderBusy] = useState(true);
  const [command, setCommand] = useState<Command | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [refresh, setRefresh] = useState(0);
  const [deliveryFocus, setDeliveryFocus] = useState(0);
  const detailRequest = useRef<AbortController | null>(null);
  useEffect(() => () => detailRequest.current?.abort(), []);
  const allowed = !preview && bootstrap?.principal.role === "superadmin";
  useEffect(() => {
    if (!allowed || !platform) return;
    const controller = new AbortController();
    setBusy(true);
    setError("");
    platform
      .request<{
        items: RecordValue[];
      }>("/model-catalog", undefined, controller.signal)
      .then(async (r) => {
        if (controller.signal.aborted) return;
        setItems(r.items);
        const current = r.items.find(row => row.id === selected?.id);
        if (current) await select(current);
        else { setSelected(null); setVersions([]); setDraftHistory([]); }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted && !detailRequest.current) setBusy(false);
      });
    return () => { controller.abort(); detailRequest.current?.abort(); };
  }, [platform, allowed, refresh]);
  useEffect(() => {
    if (!allowed || !platform) return;
    const controller = new AbortController();
    setProviderBusy(true);
    setProviderError("");
    setProviders([]);
    platform
      .request<{
        items: RecordValue[];
      }>("/model-catalog/providers/list", undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setProviders(result.items);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setProviderError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setProviderBusy(false);
      });
    return () => controller.abort();
  }, [platform, allowed, refresh]);
  const providerUnavailable = providerBusy || !!providerError;
  const publishBlocked =
    providerUnavailable ||
    !providers.some(
      (p) =>
        p.id === (selected?.draft as RecordValue)?.provider_id &&
        p.enabled === true &&
        Number(p.revision) > 0 &&
        p.credential_ref === (selected?.draft as RecordValue)?.credential_ref,
    );
  async function select(row: RecordValue) {
    if (!platform) return;
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setError("");
    setSelected(null);
    setVersions([]);
    setDraftHistory([]);
    setBusy(true);
    try {
      const r = await platform.request<{
        item: RecordValue;
        versions: RecordValue[];
        draft_history: RecordValue[];
      }>("/model-catalog/" + encodeURIComponent(String(row.id)), undefined, controller.signal);
      if (controller.signal.aborted) return;
      setSelected(r.item);
      setVersions(r.versions);
      setDraftHistory(r.draft_history ?? []);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (!controller.signal.aborted) { detailRequest.current = null; setBusy(false); }
    }
  }
  if (!allowed || !platform)
    return <p role="alert">仅平台超级管理员可管理模型发布。</p>;
  return (
    <section className="grid gap-4 p-6">
      <h1 className="text-2xl font-semibold">模型发布管理</h1>
      <section
        className="grid gap-3 rounded-lg border p-4"
        aria-label="供应商绑定与状态"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">供应商绑定与状态</h2>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || providerUnavailable}
            onClick={() => setCommand(providerCommand())}
          >
            登记供应商
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          停用将影响下列已发布模型；重新启用不会自动重新上架。凭据仅填写已配置引用，不输入密钥。
        </p>
        {providerBusy && <p role="status">加载供应商…</p>}
        {providerError && (
          <p role="alert">
            供应商加载失败：{providerError}
            。请刷新核对；当前不能发布或修改供应商。
          </p>
        )}
        <div className="grid gap-2 md:grid-cols-2">
          {providers.map((p) => (
            <div
              key={String(p.id)}
              className="flex min-w-0 flex-col gap-2 rounded-md border p-3 text-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="min-w-0 break-all font-semibold">
                  {String(p.display_name)}
                </h3>
                <Badge
                  tone={
                    Number(p.revision) === 0
                      ? "warning"
                      : p.enabled
                        ? "success"
                        : "neutral"
                  }
                >
                  {Number(p.revision) === 0
                    ? "待登记（尚未启用）"
                    : p.enabled
                      ? "启用"
                      : "停用"}
                </Badge>
              </div>
              <p className="break-all text-xs text-muted-foreground">
                ID：{String(p.id)} · 修订 {String(p.revision)}
              </p>
              <p className="break-all text-xs text-muted-foreground">
                凭据引用：{String(p.credential_ref || "—")}
              </p>
              <p className="break-all text-xs">
                受影响发布：
                {((p.affected_models ?? []) as RecordValue[])
                  .map(
                    (m) => `${m.display_name ?? m.id} (${m.id}) v${m.version}`,
                  )
                  .join("、") || "无"}
              </p>
              <Button
                className="mt-auto self-end"
                size="sm"
                disabled={busy || providerUnavailable}
                variant="outline"
                onClick={() => setCommand(providerCommand(p))}
              >
                编辑与启停
              </Button>
            </div>
          ))}
        </div>
      </section>
      <DeliveryPanel client={platform} refresh={refresh} focus={deliveryFocus} model={selected && Number(selected.published_version) > 0 ? { id: String(selected.id), version: String(selected.published_version), scopes: ((versions.find(v => v.version === selected.published_version)?.model as RecordValue | undefined)?.scopes ?? []) as RecordValue[] } : undefined} />
      <div className="flex gap-2">
        <Button
          disabled={busy || providerUnavailable}
          onClick={() => setCommand(catalogDraftCommand(undefined, providers))}
        >
          创建模型草稿
        </Button>
        <Button disabled={busy} onClick={() => setRefresh((v) => v + 1)}>
          刷新
        </Button>
      </div>
      {error && (
        <p role="alert">{error} 请刷新后重试；版本冲突需重新读取草稿。</p>
      )}
      {busy && <p role="status">加载中…</p>}
      {!busy && !error && !items.length && <p>暂无模型，请创建首个草稿。</p>}
      <ul>
        {items.map((row) => {
          const status = modelCatalogStatus(row.status);
          return (
          <li
            key={String(row.id)}
            className="flex min-w-0 flex-wrap items-center gap-4 border-b p-3 [overflow-wrap:anywhere]"
          >
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void select(row)}
            >
              {String((row.draft as RecordValue)?.display_name ?? row.id)}
            </Button>
            <span>
              {String(row.id)} ·{" "}
              <Badge tone={status.tone}>{status.label}</Badge>{" "}
              · {Number(row.published_version) > 0 ? `发布版本 ${String(row.published_version)}` : "未发布"}
            </span>
          </li>
        ); })}
      </ul>
      {selected && (
        <section className="grid min-w-0 gap-5 rounded-lg border p-4 [overflow-wrap:anywhere]">
          <h2 className="text-lg font-semibold">
            模型 {String(selected.id)}
            <span className="mt-1 block text-sm font-normal text-muted-foreground">{Number(selected.published_version) > 0 ? `发布版本 ${String(selected.published_version)}` : "未发布"} · 草稿修订 {String(selected.revision)}</span>
          </h2>
          <a href="#model-delivery" onClick={() => setDeliveryFocus(v => v + 1)} className="text-sm underline">查看节点分发</a>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={providerUnavailable}
              onClick={() =>
                setCommand(catalogDraftCommand(selected, providers))
              }
            >
              编辑草稿
            </Button>
            {modelPublicationCommands(selected).map((c) => (
              <Button
                key={c.title}
                variant="outline"
                disabled={c.title === "发布模型" && publishBlocked}
                onClick={() => setCommand(c)}
              >
                {c.title}
              </Button>
            ))}
          </div>
          {publishBlocked && (
            <p>
              无法发布草稿：请确认供应商已登记、已启用且凭据引用与草稿一致；供应商加载失败时须先刷新。下架和紧急停用仍可操作。
            </p>
          )}
          <PublishedModelDetails selected={selected} versions={versions} />
          <details className="rounded-lg border p-4">
          <summary className="cursor-pointer font-medium">修订与发布历史</summary>
          <div className="mt-4 grid gap-3">
          <h3 className="font-medium">草稿修订</h3>
          {!draftHistory.length && <p>尚无草稿修订记录。</p>}
          {draftHistory.map((h) => (
            <p key={String(h.revision)}>
              修订 {String(h.revision)} · 操作人 {String(h.actor_id)} ·{" "}
              {catalogDate(h.created_at)} · 原因：{String(h.reason)}
            </p>
          ))}
          <h3 className="mt-3 font-medium">历史发布</h3>
          {!versions.length && <p>尚无发布版本。</p>}
          {versions.map((v) => (
            <details key={String(v.version)}>
              <summary>
                版本 {String(v.version)} ·{" "}
                {(
                  {
                    publish: "发布",
                    disable: "下架",
                    emergency_disable: "紧急停用",
                    rollback: "回滚",
                  } as Record<string, string>
                )[String(v.action)] ?? "未知操作"}{" "}
                · {catalogDate(v.created_at)} · {String(v.reason)}
              </summary>
              <p>操作人：{String(v.actor_id)}</p>
              <ReleaseVerification verification={v.verification as RecordValue | undefined} />
              <ModelDetails model={v.model as RecordValue} />
            </details>
          ))}
          </div>
          </details>
        </section>
      )}
      {command && (
        <CommandDialog
          command={command}
          client={platform}
          onClose={() => setCommand(null)}
          onSaved={() => setRefresh((v) => v + 1)}
        />
      )}
    </section>
  );
}
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'provider_enabled').sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, comparable(item)]));
  return value;
}
export function businessModelPriceUrl(model: unknown, configured = import.meta.env.VITE_BUSINESS_ADMIN_URL, development = import.meta.env.DEV): string | null {
  if (typeof model !== 'string' || !model.trim()) return null;
  const base = configured?.trim() || (development ? 'http://127.0.0.1:5175/' : '');
  if (!base) return null;
  try {
    const url = new URL(base, window.location.origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    url.search = '';
    url.pathname = url.pathname.replace(/\/$/, '') + '/system-models';
    url.search = defaultStringifySearch({ view: 'access', model });
    return url.href;
  } catch { return null; }
}
function PublishedPriceLink({ model, inactive }: { model: RecordValue; inactive: boolean }) {
  const href = businessModelPriceUrl(model.id);
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
    <span className="break-all">{inactive ? '保留版本售价引用' : '发布版本售价引用'}：{typeof model.pricing_ref === 'string' && model.pricing_ref.trim() ? model.pricing_ref : '未记录'}</span>
    {href ? <a className="underline underline-offset-4" href={href} target="_blank" rel="noopener noreferrer">查看业务端当前售价 ↗</a> : <span className="text-muted-foreground">业务后台地址未配置或无效</span>}
  </div>;
}
export function businessModelGuardrailUrl(model: unknown): string | null {
  const href = businessModelPriceUrl(model);
  if (!href) return null;
  const url = new URL(href);
  url.searchParams.set('feature', 'guardrail');
  return url.href;
}
function PublishedGuardrailLink({ model, inactive }: { model: RecordValue; inactive: boolean }) {
  const href = businessModelGuardrailUrl(model.id);
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
    <span className="break-all">{inactive ? '保留版本防护引用' : '发布版本防护引用'}：{typeof model.guardrail_policy_ref === 'string' && model.guardrail_policy_ref.trim() ? model.guardrail_policy_ref : '未记录'}</span>
    {href ? <a className="underline underline-offset-4" href={href} target="_blank" rel="noopener noreferrer">查看业务防护关联 ↗</a> : <span className="text-muted-foreground">业务后台地址未配置或无效</span>}
  </div>;
}
export function PublishedModelDetails({ selected, versions }: { selected: RecordValue; versions: RecordValue[] }) {
  const published = versions.find(v => v.version === selected.published_version);
  const draft = selected.draft as RecordValue;
  const inactive = ['disabled', 'emergency_disabled'].includes(String(selected.status)) || ['disable', 'emergency_disable'].includes(String(published?.action));
  const same = published && JSON.stringify(comparable(published.model)) === JSON.stringify(comparable(draft));
  return <div className="grid min-w-0 gap-4">
    {published ? <><h3 className="font-semibold">{inactive ? '下架版本保留内容' : '当前发布内容'}{same && !inactive ? ' · 与草稿一致' : ''}</h3><p className="text-sm text-muted-foreground">{modelCatalogStatus(selected.status).label} · 版本 {String(published.version)} · 操作人 {String(published.actor_id ?? '—')} · 原因：{String(published.reason || '—')}</p><PublishedPriceLink model={published.model as RecordValue} inactive={inactive} /><PublishedGuardrailLink model={published.model as RecordValue} inactive={inactive} /><ReleaseVerification verification={published.verification as RecordValue | undefined} /><ModelDetails model={published.model as RecordValue} hidePublishedReferences />
    {!same && <details className="rounded-lg border p-4"><summary className="cursor-pointer font-medium">草稿有变更 · 展开对比</summary><div className="mt-4"><ModelDetails model={draft} /></div></details>}</> : <><h3 className="font-semibold">当前草稿 · 未发布</h3><ModelDetails model={draft} /></>}
  </div>;
}
function ModelDetails({ model, hidePublishedReferences = false }: { model: RecordValue; hidePublishedReferences?: boolean }) {
  return (
    <dl className="grid gap-4 rounded-lg border p-4 text-sm sm:grid-cols-2 xl:grid-cols-3">
      {Object.entries(model)
        .filter(([key]) => key !== "scopes" && key !== "provider_enabled" && !(hidePublishedReferences && ["pricing_ref", "guardrail_policy_ref"].includes(key)))
        .map(([key, value]) => (
          <div key={key} className="min-w-0">
            <dt className="mb-1 text-xs text-muted-foreground">
              {(
                {
                  id: "模型 ID",
                  display_name: "显示名",
                  provider_id: "供应商",
                  upstream_model: "上游模型",
                  credential_ref: "凭据引用",
                  provider_enabled: "供应商启用",
                  context_tokens: "上下文上限",
                  output_tokens: "输出上限",
                  capabilities: "模型能力",
                  thinking_levels: "思考级别",
                  thinking_level: "默认思考档位",
                  pricing_ref: "价格引用",
                  guardrail_policy_ref: "防护策略引用",
                } as Record<string, string>
              )[key] ?? key}
            </dt>
            <dd className="break-all font-medium">
              {Array.isArray(value)
                ? value.join("、") || "—"
                : typeof value === "boolean"
                  ? value
                    ? "是"
                    : "否"
                  : String(value ?? "—")}
            </dd>
          </div>
        ))}
      <div className="order-first grid gap-1 sm:col-span-2 xl:col-span-3">
        <dt className="text-xs text-muted-foreground">租户授权</dt>
        {!(model.scopes as unknown[] | undefined)?.length && <dd>—</dd>}
        {((model.scopes ?? []) as RecordValue[]).map((s, i) => (
          <dd key={i}>
            租户 {String(s.tenant_id)} · 配置{" "}
            {(s.configuration_ids as string[]).join("、") || "全部"} · 节点{" "}
            {(s.node_ids as string[]).join("、") || "—"} · 能力{" "}
            {(s.capabilities as string[]).join("、") || "—"}
          </dd>
        ))}
      </div>
    </dl>
  );
}
export function providerCommand(row?: RecordValue): Command {
  const affected = (row?.affected_models ?? []) as RecordValue[];
  return {
    title: row ? "编辑供应商绑定与状态" : "登记供应商",
    path:
      "/model-catalog/providers/" +
      encodeURIComponent(String(row?.id ?? "")) +
      "/changes",
    bodyOmit: ["id"],
    refreshOnConflict: true,
    confirm: String(row?.id ?? "登记供应商"),
    hint:
      "请核对受影响的已发布模型和版本：" +
      (affected.map((m) => `${m.id} v${m.version}`).join("、") || "无") +
      "。停用后重新启用不会自动重新上架；有活动发布时须先停用才能更换凭据引用。冲突请关闭并刷新核对，不会自动重试。",
    fields: [
      {
        key: "id",
        label: "供应商 ID",
        required: true,
        initial: row?.id,
        locked: !!row,
      },
      {
        key: "display_name",
        label: "显示名",
        required: true,
        initial: row?.display_name,
      },
      {
        key: "credential_ref",
        label: "已配置凭据引用（不是密钥）",
        required: true,
        initial: row?.credential_ref,
      },
      {
        key: "enabled",
        label: "供应商启用",
        kind: "boolean",
        initial: row?.enabled ?? false,
      },
      { key: "reason", label: "变更原因", required: true },
    ],
    resolvePath: (body) =>
      "/model-catalog/providers/" +
      encodeURIComponent(String(body.id)) +
      "/changes",
    payload: (values) => {
      if (
        row?.enabled &&
        affected.length &&
        values.credential_ref !== row.credential_ref
      )
        throw new CommandFieldError(
          "credential_ref",
          "有活动发布，请先停用并刷新后再更换引用。",
        );
      return {
        id: values.id,
        revision: row?.revision ?? 0,
        display_name: values.display_name,
        credential_ref: values.credential_ref,
        enabled: values.enabled,
        reason: values.reason,
        affected_models: affected.map((m) => ({
          id: m.id,
          version: m.version,
        })),
      };
    },
  };
}

function catalogDate(value: unknown) {
  return value
    ? new Date(String(value)).toLocaleString("zh-CN", { hour12: false })
    : "—";
}

export function ReleaseVerification({ verification }: { verification?: RecordValue }) {
  return <p>发布核验方式：计费 {({ free: "免费", per_success: "按成功次数", characters: "按字符", tokens: "按 Token" } as Record<string, string>)[String(verification?.pricing_mode)] ?? "未记录"} · 审核 {({ enforce: "强制审核", observe: "观察" } as Record<string, string>)[String(verification?.guardrail_mode)] ?? "未记录"}</p>;
}

export function modelCatalogStatus(value: unknown): { label: string; tone: 'neutral' | 'info' | 'success' | 'danger' } {
  switch (value) {
    case 'draft': return { label: '草稿', tone: 'info' };
    case 'published': return { label: '已发布', tone: 'success' };
    case 'disabled': return { label: '已下架', tone: 'neutral' };
    case 'emergency_disabled': return { label: '紧急停用', tone: 'danger' };
    default: return { label: '未知状态', tone: 'neutral' };
  }
}
