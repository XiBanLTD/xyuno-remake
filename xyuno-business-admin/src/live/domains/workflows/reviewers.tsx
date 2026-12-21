import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accountsRequest } from "../accounts/admin-accounts-api";
import { adminRequest, apiPath, rows, str, type Row } from "../../infra/api";
import { useAdminTarget } from "../../infra/target";
import { useAdmin } from "../../auth/session";

type Selection = { selected: string[]; set: (ids: string[]) => void; single?: boolean; actor: string; tenant: string };

function personLabel(person: Row) {
  const id = str(person.id), account = str(person.username) || id, name = str(person.name);
  return name && name !== account ? `${name}（${account}）` : account;
}

function DirectoryPicker({ selected, set, single, actor, tenant, token }: Selection & { token: string }) {
  const target = useAdminTarget();
  const [input, setInput] = useState("");
  const [people, setPeople] = useState<Row[]>([]);
  const [labels, setLabels] = useState<Map<string, string>>(() => new Map());
  const [next, setNext] = useState("");
  const [request, setRequest] = useState({ query: "", cursor: "" });
  const [busy, setBusy] = useState(true), [error, setError] = useState("");
  const [active, setActive] = useState(-1);
  const listId = useId(), list = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: request.query, reviewer_tenant: tenant, status: "enabled", cursor: request.cursor, limit: "30" });
        const page = target.version === "v0" ? await adminRequest(token, apiPath("product/reviewers", params), "GET", undefined, undefined, target) : await accountsRequest(token, apiPath("", params), undefined, controller.signal);
        if (controller.signal.aborted) return;
        const matches = rows(page.items).filter(person => !person.disabled &&
          (person.role === "superadmin" || !tenant || str(person.tenant_id || person.id) === tenant));
        setPeople(previous => request.cursor ? [...previous, ...matches] : matches);
        setLabels(previous => {
          const updated = new Map(previous);
          for (const person of matches) updated.set(str(person.id), personLabel(person));
          return updated;
        });
        setNext(str(page.next_cursor));
      } catch (err) {
        if (!controller.signal.aborted) setError((err as Error).message);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }, request.cursor ? 0 : 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [token, tenant, request, target]);

  function load(query: string, cursor: string) {
    setError(""); setBusy(true); setRequest({ query, cursor });
  }
  function changeInput(value: string) {
    setInput(value);
    if (value.trim() === request.query) return;
    setPeople([]); setActive(-1); setNext(""); load(value.trim(), "");
  }
  function toggle(id: string) {
    set(selected.includes(id) ? selected.filter(value => value !== id) : single ? [id] : [...selected, id]);
  }

  return <div className="grid gap-2">
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="已选审核人员">
      {selected.map(id => {
        const label = labels.get(id) || id;
        return <Button type="button" key={id} size="sm" variant="secondary" className="h-auto max-w-full whitespace-normal break-all"
          title={id} aria-label={'移除 ' + label} onClick={() => set(selected.filter(s => s !== id))}>{label} ×</Button>;
      })}
      {actor && !selected.includes(actor) && <Button type="button" size="sm" variant="outline" onClick={() => set(single ? [actor] : [...selected, actor])}>添加我</Button>}
    </div>
    <Input ref={search} role="combobox" aria-label="搜索可选审核人员" aria-autocomplete="list" aria-expanded="true"
      aria-controls={listId} aria-activedescendant={people[active] ? `${listId}-${active}` : undefined}
      placeholder="搜索姓名、用户名或账号 ID" autoComplete="off" value={input}
      onChange={e => changeInput(e.target.value)} onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!people.length) return;
          const index = e.key === 'ArrowDown' ? Math.min(active + 1, people.length - 1) : active < 0 ? people.length - 1 : Math.max(active - 1, 0);
          setActive(index); list.current?.children[index]?.scrollIntoView?.({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const person = people[active < 0 ? 0 : active];
          if (person) toggle(str(person.id));
        }
      }} />
    <div className="rounded-md border text-sm">
      <div id={listId} ref={list} role="listbox" aria-label="可选审核人员" aria-busy={busy} aria-multiselectable={!single}
        className="max-h-44 overflow-y-auto p-1">
        {people.map((person, index) => {
          const id = str(person.id), label = personLabel(person), chosen = selected.includes(id);
          return <button type="button" key={id} id={`${listId}-${index}`} role="option" tabIndex={-1} aria-selected={chosen}
            className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-start hover:bg-accent data-[active=true]:bg-accent"
            data-active={index === active} onMouseDown={event => event.preventDefault()}
            onClick={() => { search.current?.focus(); setActive(index); toggle(id); }}>
            <span className="break-all">{label}</span>{chosen && <span className="shrink-0 text-xs text-muted-foreground">已选</span>}
          </button>;
        })}
      </div>
      {busy ? <p role="status" className="px-3 pb-2 text-muted-foreground">搜索中…</p> : error ? <p role="alert" className="px-3 pb-2 text-destructive">{error}</p> :
        !people.length && <p role="status" className="px-3 pb-2 text-muted-foreground">没有匹配的可用人员</p>}
      {!busy && (error || next) && <Button type="button" variant="link" size="sm" onClick={() => {
        search.current?.focus(); load(request.query, error ? request.cursor : next);
      }}>{error ? "重试" : "更多人员"}</Button>}
    </div>
  </div>;
}

export function ReviewerPicker(props: Selection) {
  const { token } = useAdmin();
  return <DirectoryPicker key={JSON.stringify([props.tenant, token])} token={token} {...props} />;
}
