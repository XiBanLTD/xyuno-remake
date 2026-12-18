import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { useContext } from 'react';
import { RiskSourceContext, suspensionRiskSource } from '../domains/accounts/risk-context';
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { RightDrawer } from "@/components/shared/right-drawer";
import { GuardedDialog } from "@/components/shared/dialog";
import { avatarFromFile } from "./account-avatar";
import { adminRequest, ApiError, type Row } from "../infra/api";
import { supportsReplay } from "./forms/replay";
import { visibleFields } from "./forms/fields";
import type { FormSpec } from "./forms/model";
import { useAdmin } from "../auth/session";
import { Choice } from "./choice";
import { DataView } from "./data-view";

export function ActionDialog({
  spec,
  children,
  drawer = false,
  onClose,
  onSaved,
}: {
  spec: FormSpec;
  children?: ReactNode;
  inlineLabels?: boolean;
  drawer?: boolean;
  onClose: () => void;
  onSaved: (result: Row) => void;
}) {
  const fieldRowClass = "admin-form-field";
  const caption = (label: string) => <span className="font-medium">{label}</span>;
  const Container = drawer ? RightDrawer : GuardedDialog;
  const { token, profile, target } = useAdmin();
  const riskContext = useContext(RiskSourceContext);
  const riskSource = riskContext && spec.title === '停用账号' ? suspensionRiskSource(riskContext, profile?.role, target?.version, spec, {status:'suspended',expected_status:'active'}) : undefined;
  const [value, setValue] = useState(spec.initial),
    [busy, setBusy] = useState(false),
    [unknown, setUnknown] = useState(false),
    [conflict, setConflict] = useState(false),
    [status, setStatus] = useState<Row>(),
    [error, setError] = useState(""),
    [confirmed, setConfirmed] = useState(false);
  const [processingAvatar, setProcessingAvatar] = useState(false);
  const locked = processingAvatar || busy || unknown;
  useEffect(() => {
    if (error) toast.error(error, { id: "business-action-error" });
    else toast.dismiss("business-action-error");
  }, [error]);
  const last = useRef<{ body: Row; key: string; method: string; path: string; statusPath: string } | undefined>(undefined);
  const active = useRef(false);
  const checkStatus = unknown && !!last.current && !supportsReplay(last.current.method, last.current.path);
  const signature = (v: Record<string, string>) => {
    try {
      return JSON.stringify(spec.body(v));
    } catch {
      return JSON.stringify(v);
    }
  };
  const dirty = signature(value) !== signature(spec.initial);
  const finished = useRef(false);
  async function submit() {
    if (active.current || processingAvatar || conflict || (spec.requireChange && !dirty && !unknown)) return;
    active.current = true;
    try {
      if (checkStatus) {
        setBusy(true);
        setError("");
        setStatus(undefined);
        setStatus(await adminRequest(token, last.current!.statusPath));
        return;
      }
      const body = unknown ? last.current!.body : spec.body(value);
      if (!unknown && riskContext && spec.title === '停用账号') {
        const source = suspensionRiskSource(riskContext, profile?.role, target?.version, spec, body);
        if (!source) throw new Error('风险来源与当前停用账号不一致，请关闭并重新核实。');
        body.risk_source = source;
      }
      if (!unknown) spec.validate?.(body);
      if (spec.confirm && !confirmed) {
        setConfirmed(true);
        return;
      }
      if (!unknown && (!last.current || last.current.method !== spec.method ||
          last.current.path !== spec.path || JSON.stringify(last.current.body) !== JSON.stringify(body))) {
        last.current = { body: structuredClone(body), key: crypto.randomUUID(), method: spec.method, path: spec.path, statusPath: spec.statusPath };
      }
      const operation = last.current!;
      setBusy(true);
      setError("");
      const result = await adminRequest(token, operation.path, operation.method, operation.body, operation.key);
      setUnknown(false);
      finished.current = true;
      onSaved(result);
    } catch (e) {
      const message = (e as Error).message +
          (e instanceof ApiError && e.status === 409
            ? " 请取消当前编辑并刷新记录，确认最新版本后重新操作。"
            : "") +
          (e instanceof ApiError && e.retryAfter
            ? " 请等待 " + e.retryAfter + " 秒后重试。"
            : "");
      if (spec.path.startsWith("product/registration-invites") && e instanceof ApiError &&
          ["unauthorized", "permission_denied", "management_unavailable"].includes(e.code)) {
        toast.error(message);
      } else {
        setError(message);
      }
      if (spec.conflictRequiresRefresh && e instanceof ApiError && e.status === 409) setConflict(true);
      if (checkStatus) return;
      if (!(e instanceof ApiError && e.uncertain)) last.current = undefined;
      setUnknown(
        e instanceof ApiError && e.uncertain && ![409, 429].includes(e.status),
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <Container
        title={spec.title}
        description={
          spec.description || (spec.title === "启用账号"
            ? "启用后用户需要重新登录。"
            : spec.title === "沙箱通过"
              ? "此操作不会产生真实打款。"
              : undefined)
        }
        dirty={dirty}
        busy={locked}
        completed={finished}
        onClose={onClose}
        footer={
          <>
          {checkStatus && status && <Button type="button" variant="outline" disabled={busy} onClick={() => {
            finished.current = true;
            onClose();
          }}>已核对状态，关闭</Button>}
          <Button form="live-action" type="submit" variant={spec.destructive ? "destructive" : "default"} disabled={processingAvatar || busy || conflict || (spec.requireChange && !dirty && !unknown)}>
            {busy
              ? (checkStatus ? "查询中…" : "提交中…")
              : unknown
                ? (checkStatus ? "查询业务状态" : "重试原请求")
                : confirmed
                  ? "确认执行"
                  : spec.submitLabel ?? (spec.destructive ? "确认删除" : spec.requireChange ? "保存修改" : "提交")}
          </Button>
          </>
        }
      >
        <form
          id="live-action"
          className="admin-form grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {riskSource && <p role="status">本次手动停用将关联已核实的风险复核工单。</p>}
          {visibleFields(spec, value).map((f) => (
            <div key={f.key}>
              {f.type === "select" ? (
                <Choice
                  formField
                  label={f.label}
                  value={value[f.key]}
                  options={f.options || []}
                  disabled={locked || f.disabled}
                  onChange={(v) => {
                    setValue(f.selectValues ? f.selectValues(v, value) : { ...value, [f.key]: v });
                    setConfirmed(false);
                  }}
                />
              ) : f.type === "avatar" ? (
                <div className="admin-form-field">
                  <label htmlFor="account-avatar">{caption(f.label)}</label>
                  <div className="grid min-w-0 gap-2">
                    {value[f.key] && <img src={value[f.key]} alt="当前头像" referrerPolicy="no-referrer" className="size-14 rounded-full object-cover" />}
                    <Input id="account-avatar" type="file" accept="image/png,image/jpeg,image/gif,image/webp" disabled={locked}
                      onChange={async event => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = "";
                        if (!file) return;
                        setProcessingAvatar(true);
                        setError("");
                        try {
                          const avatar = await avatarFromFile(file);
                          setValue(previous => ({ ...previous, [f.key]: avatar }));
                        } catch (failure) {
                          setError((failure as Error).message);
                        } finally {
                          setProcessingAvatar(false);
                        }
                      }} />
                    {processingAvatar && <p role="status">正在处理头像…</p>}
                    {value[f.key] && <Button type="button" variant="outline" className="justify-self-start" disabled={locked}
                      onClick={() => setValue(previous => ({ ...previous, [f.key]: "" }))}>移除头像</Button>}
                  </div>
                </div>
              ) : f.type === "checkbox" ? (
                <label
                  htmlFor={`live-action-${f.key}`}
                  className={fieldRowClass}
                >
                  <span className="font-medium">{caption(f.label)}</span>
                  <span className="admin-form-control flex min-h-9 items-center">
                    <Checkbox
                      id={`live-action-${f.key}`}
                      className="rounded"
                      checked={value[f.key] === "true"}
                      disabled={locked || f.disabled}
                      onCheckedChange={(checked) => {
                        setValue({ ...value, [f.key]: String(checked === true) });
                        setConfirmed(false);
                      }}
                    />
                  </span>
                </label>
              ) : f.type === "datetime-local" ? (
                <div className={fieldRowClass}>
                  <span className="font-medium">{caption(f.label)}</span>
                  <span className="grid min-w-0 justify-items-start">
                    <DatePicker withTime showLabel={false} label={f.label} value={value[f.key] || ""} required={f.required}
                      disabled={locked || f.disabled} onChange={next => { setValue({ ...value, [f.key]: next }); setConfirmed(false); }} />
                    {/* Mirrors the value so the form's native required check still covers the picker. */}
                    <input aria-hidden="true" tabIndex={-1} className="sr-only" required={f.required} value={value[f.key] || ""} onChange={() => undefined} />
                  </span>
                </div>
              ) : (
                <label className={fieldRowClass}>
                  <span className="font-medium">{caption(f.label)}</span>
                  {f.type === "textarea" ? (
                    <Textarea
                      placeholder={f.placeholder}
                      maxLength={f.maxLength}
                      value={value[f.key] || ""}
                      disabled={locked || f.disabled}
                      required={f.required}
                      onChange={(e) => {
                        setValue({ ...value, [f.key]: e.target.value });
                        setConfirmed(false);
                      }}
                    />
                  ) : (
                    <Input
                      type={f.type || "text"}
                      placeholder={f.placeholder}
                      autoComplete={f.type === "password" ? "new-password" : undefined}
                      minLength={f.type === "password" ? 8 : undefined}
                      maxLength={f.type === "password" ? 128 : f.maxLength}
                      value={value[f.key] || ""}
                      disabled={locked || f.disabled}
                      required={f.required}
                      onChange={(e) => {
                        setValue({ ...value, [f.key]: e.target.value });
                        setConfirmed(false);
                      }}
                    />
                  )}
                </label>
              )}
            </div>
          ))}
          {spec.path.startsWith("product/reviews/") && (
            <div className="flex flex-wrap gap-2">
              {[
                "封面与内容不符",
                "含成年人向元素",
                "涉嫌搬运他人作品",
                "信息不完整",
              ].map((reason) => (
                <Button
                  key={reason}
                  type="button"
                  variant="outline"
                  disabled={locked}
                  onClick={() => {
                    setValue({ ...value, reason });
                    setConfirmed(false);
                  }}
                >
                  {reason}
                </Button>
              ))}
            </div>
          )}
          {conflict && <p role="alert">记录状态发生冲突。请取消当前编辑，刷新并核对最新记录后重新操作。</p>}
          {confirmed && <p role="status">请确认本次{spec.title}操作。</p>}
          {unknown && (
            <p>
              {checkStatus ? "请求结果尚未确认，请查询并核对业务状态。" : "请求结果尚未确认。重试将使用原参数和原幂等键。"}
            </p>
          )}
          {checkStatus && status && <section><h3>当前业务状态</h3><DataView data={status} /></section>}
        </form>
        {children}
      </Container>
    </>
  );
}
