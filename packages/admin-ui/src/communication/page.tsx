import { SelectControl } from '../select-control'
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { useEffect, useRef, useState } from "react";
import { ApiError, type AdminClient } from "./client";
import { Button } from "@/components/ui/button";
import { GuardedDialog as Dialog } from "@/components/shared/dialog";
import { Connection } from "./connection";
import { Editor, type Form } from "./editor";
import {
  directions,
  label,
  root,
  time,
  version,
  useRead,
  type Catalog,
  type Detail,
  type Mutation,
  type Operation,
  type Page,
  type Pending,
  type Summary,
} from "./model";
import { Field, Pager, selectClass, Table } from "./views";

export function Manager({
  client,
  actor,
}: {
  client: AdminClient;
  actor: string;
}) {
  const storageKey = "service-connections:request:" + actor;
  const [pending, setPending] = useState<Pending | null>(() =>
    JSON.parse(sessionStorage.getItem(storageKey) ?? "null"),
  );
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState("");
  const [formCatalog, setFormCatalog] = useState<Catalog>();
  const [form, setForm] = useState<Form | null>(null);
  const [selected, setSelected] = useState<string>();
  const [draftFocus, setDraftFocus] = useState<number>();
  const [focus, setFocus] = useState<string>();
  const [tick, setTick] = useState(0);
  const [env, setEnv] = useState("");
  const [direction, setDirection] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({
    page: String(page),
    page_size: "20",
    environment: env,
    direction,
    status,
  });
  const list = useRead<Page<Summary>>(client, root + "?" + query, tick);
  const catalog = useRead<Catalog>(client, root + "/catalog", tick);
  const detail = useRead<Detail>(
    client,
    selected ? root + "/" + encodeURIComponent(selected) : null,
    tick,
  );
  const watching = Boolean(selected);
  useEffect(() => {
    if (!watching || form || pending) return;
    const timer = window.setInterval(() => setTick((t) => t + 1), 10000);
    return () => clearInterval(timer);
  }, [watching, form, pending]);
  function clearRequest() {
    sessionStorage.removeItem(storageKey);
    setPending(null);
    setNotFound(false);
  }
  async function perform(
    request: Pending,
    lookup: boolean,
    recovering = false,
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotFound(false);
    try {
      const result = lookup
        ? await client.request<Detail | Operation>(
            root +
              "/requests/lookup?" +
              new URLSearchParams({
                environment: request.environment,
                kind: request.kind,
              }),
            undefined,
            undefined,
            { idempotency: request.key },
          )
        : await client.request<Detail | Operation>(
            request.path,
            request.body,
            undefined,
            { idempotency: request.key },
          );
      clearRequest();
      setForm(null);
      setSelected("id" in result ? result.id : request.connection);
      setDraftFocus(
        "revisions" in result ? result.revisions.at(-1)?.revision : undefined,
      );
      setFocus("operation_id" in result ? result.operation_id : undefined);
      setTick((t) => t + 1);
    } catch (err) {
      if (lookup && err instanceof ApiError && err.status === 404) {
        setError("尚未查到原请求记录。可以使用原参数和原请求标识再次提交。");
        setNotFound(true);
      } else {
        setError(err instanceof Error ? err.message : "请求失败");
        if (
          !recovering &&
          !lookup &&
          err instanceof ApiError &&
          !err.uncertain &&
          err.status !== 401
        )
          clearRequest();
      }
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  function send(mutation: Mutation) {
    if (pending || lock.current) return;
    const request = { ...mutation, key: crypto.randomUUID() };
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(request));
    } catch {
      setError("浏览器无法保存待核实请求，请允许本页使用会话存储后再提交。");
      return;
    }
    setPending(request);
    void perform(request, false);
  }
  function open(f: Form) {
    if (!catalog.data) return;
    setError("");
    setFormCatalog(catalog.data);
    setForm(f);
  }
  const feedback = (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {pending && (
        <div className="space-y-2 text-sm">
          <p>
            {pending.environment} · {label(pending.kind)} · 请求标识{" "}
            <code>{pending.key}</code>
          </p>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void perform(pending, true)}
          >
            查询原请求
          </Button>{" "}
          {notFound && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void perform(pending, false, true)}
            >
              同键重送原请求
            </Button>
          )}
        </div>
      )}
    </>
  );
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">服务间通信</h1>
          <p className="text-sm text-muted-foreground">
            管理 Admin 与 Client 之间的连接、节点和配置版本。
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" disabled={list.busy || catalog.busy || detail.busy} onClick={() => setTick((t) => t + 1)}>
            刷新状态
          </Button>
          <Button
            disabled={!catalog.data?.profiles.length || Boolean(pending)}
            onClick={() => open({ kind: "create" })}
          >
            登记连接
          </Button>
        </div>
      </header>
      {catalog.error && <p role="alert">{catalog.error}</p>}
      {catalog.data?.profiles.length === 0 && (
        <p className="text-sm">
          尚未预置节点与配置组合，请先在部署端登记公开引用。
        </p>
      )}
      <div className="flex flex-wrap gap-4">
        <Field title="环境">
          <SelectControl
            className={selectClass}
            value={env}
            onValueChange={(e) => {
              setEnv(e);
              setPage(1);
            }}
          >
            <option value="">全部环境</option>
            {catalog.data?.environments.map((e) => (
              <option key={e}>{e}</option>
            ))}
          </SelectControl>
        </Field>
        <Field title="通信方向">
          <SelectControl
            className={selectClass}
            value={direction}
            onValueChange={(e) => {
              setDirection(e);
              setPage(1);
            }}
          >
            <option value="">全部方向</option>
            {Object.entries(directions).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </SelectControl>
        </Field>
        <Field title="连接状态">
          <SelectControl
            className={selectClass}
            value={status}
            onValueChange={(e) => {
              setStatus(e);
              setPage(1);
            }}
          >
            <option value="">全部状态</option>
            {[
              "draft",
              "converged",
              "preparing",
              "discarding",
              "activating",
              "verifying",
              "partial",
              "unknown",
              "failed",
            ].map((v) => (
              <option key={v} value={v}>
                {label(v)}
              </option>
            ))}
          </SelectControl>
        </Field>
      </div>
      {list.error && <p role="alert">{list.error}</p>}
      {list.data ? (
        <>
          <Table
            headers={[
              "连接",
              "环境与方向",
              "状态",
              "期望 / 最近一致",
              "节点数",
              "证书最近到期",
              "最近操作人 / 时间",
            ]}
            rows={list.data.items.map((c) => [
              <Button
                variant="link"
                onClick={() => {
                  setSelected(c.id);
                  setFocus(undefined);
                  setDraftFocus(undefined);
                }}
              >
                {c.name}
              </Button>,
              c.environment + " · " + directions[c.direction],
              label(c.status),
              version(c.desired_revision) +
                " / " +
                version(c.last_converged_revision),
              c.node_count,
              time(c.nearest_expiry),
              (c.last_actor ?? "—") + " / " + time(c.last_changed_at),
            ])}
            empty="尚未登记匹配的通信连接"
          />
          <Pager
            page={page}
            size={20}
            total={list.data.total}
            onPage={setPage}
          />
        </>
      ) : (
        !list.error && <DeferredLoading><p>正在读取通信连接…</p></DeferredLoading>
      )}
      {detail.error && <p role="alert">{detail.error}</p>}
      {detail.data && catalog.data && (
        <Connection
          key={detail.data.id + ":" + String(focus) + ":" + String(draftFocus)}
          initialRevision={draftFocus}
          initialOperation={focus}
          detail={detail.data}
          client={client}
          catalog={catalog.data}
          tick={tick}
          onOpen={open}
        />
      )}
      {form && formCatalog ? (
        <Editor
          form={form}
          catalog={formCatalog}
          busy={Boolean(pending) || busy}
          feedback={feedback}
          onClose={() => setForm(null)}
          onSend={send}
        />
      ) : (
        pending && (
          <Dialog title="核实原通信请求" busy onClose={() => {}}>
            {feedback}
          </Dialog>
        )
      )}
    </>
  );
}
