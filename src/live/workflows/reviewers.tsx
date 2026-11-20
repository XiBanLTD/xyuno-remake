import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accountsRequest } from "../admin-accounts-api";
import { rows, str, type Row } from "../api";
import { useAdmin } from "../session";

type Selection = { selected: string[]; set: (ids: string[]) => void; single?: boolean };

function ReviewerResults({ query, tenant, token, selected, set, single }: Selection & { query: string; tenant: string; token: string }) {
  const [people, setPeople] = useState<Row[]>([]);
  const [next, setNext] = useState("");
  const [request, setRequest] = useState({ cursor: "" });
  const [busy, setBusy] = useState(true), [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query, reviewer_tenant: tenant, status: "enabled", cursor: request.cursor, limit: "30" });
        const page = await accountsRequest(token, "?" + params, undefined, controller.signal);
        if (controller.signal.aborted) return;
        const matches = rows(page.items).filter(person => !person.disabled &&
          (person.role === "superadmin" || !tenant || str(person.tenant_id || person.id) === tenant));
        setPeople(previous => [...previous, ...matches]);
        setNext(str(page.next_cursor));
      } catch (err) {
        if (!controller.signal.aborted) setError((err as Error).message);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }, request.cursor ? 0 : 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [token, query, tenant, request]);

  function load(cursor: string) {
    setError(""); setBusy(true); setRequest({ cursor });
  }
  return <>
    <div aria-label="可选审核人员" aria-busy={busy} className="max-h-44 overflow-y-auto rounded-md border p-2 text-sm">
      {people.map(person => {
        const id = str(person.id), name = str(person.name), username = str(person.username);
        return <label key={id} className="flex cursor-pointer flex-wrap items-center gap-2 py-1">
          <input type="checkbox" aria-label={'选择审核人员 ' + (name || id) + '（' + id + '）'} checked={selected.includes(id)}
            onChange={() => set(selected.includes(id) ? selected.filter(value => value !== id) : single ? [id] : [...selected, id])} />
          {name} {username && username !== id && <span>{username}</span>} <span className="break-all text-muted-foreground">{id}</span>
        </label>;
      })}
      {busy ? <span role="status">搜索中…</span> : error ? <span role="alert">{error}</span> :
        !people.length && <span role="status">没有匹配的可用人员</span>}
    </div>
    {!busy && (error || next) && <Button type="button" variant="link" size="sm" className="justify-self-start"
      onClick={() => load(error ? request.cursor : next)}>{error ? "重试" : "更多人员"}</Button>}
  </>;
}

export function ReviewerPicker({ selected, set, actor, tenant, single = false }: Selection & { actor: string; tenant: string }) {
  const { token } = useAdmin();
  const [q, setQ] = useState("");
  const query = q.trim();
  return <div className="grid gap-2">
    <div className="flex flex-wrap items-center gap-2">{selected.map(id => <Button type="button" key={id} size="sm" variant="secondary" title={'移除 ' + id} aria-label={'移除 ' + id} onClick={() => set(selected.filter(s => s !== id))}>{id} ×</Button>)}
      {actor && !selected.includes(actor) && <Button type="button" size="sm" variant="outline" onClick={() => set(single ? [actor] : [...selected, actor])}>添加我</Button>}</div>
    <Input aria-label="搜索可选审核人员" placeholder="输入姓名或账号前缀，例如 dealer" value={q} onChange={e => setQ(e.target.value)} />
    <ReviewerResults key={JSON.stringify([query, tenant, token])} query={query} tenant={tenant} token={token} selected={selected} set={set} single={single} />
  </div>;
}
