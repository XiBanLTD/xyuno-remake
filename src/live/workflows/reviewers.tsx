import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accountsRequest } from "../admin-accounts-api";
import { rows, str, type Row } from "../api";
import { useAdmin } from "../session";

export function ReviewerPicker({ selected, set, actor, tenant, single = false }: { selected: string[]; set: (ids: string[]) => void; actor: string; tenant: string; single?: boolean }) {
  const { token } = useAdmin();
  const [q, setQ] = useState(""), [cursor, setCursor] = useState(""), [result, setResult] = useState<Row>(), [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setError(""); setResult(undefined);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: q.trim(), status: "enabled", cursor, limit: "30" });
      accountsRequest(token, "?" + params, undefined, controller.signal)
        .then(page => { if (!controller.signal.aborted) setResult(page); })
        .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [token, q, cursor]);
  const options = rows(result?.items).filter(person => !person.disabled &&
    (person.role === "superadmin" || !tenant || str(person.tenant_id || person.id) === tenant));
  return <div className="grid gap-2">
    <div className="flex flex-wrap items-center gap-2">{selected.map(id => <Button type="button" key={id} size="sm" variant="secondary" title={'移除 ' + id} aria-label={'移除 ' + id} onClick={() => set(selected.filter(s => s !== id))}>{id} ×</Button>)}
      {actor && !selected.includes(actor) && <Button type="button" size="sm" variant="outline" onClick={() => set(single ? [actor] : [...selected, actor])}>添加我</Button>}</div>
    <Input aria-label="搜索可选审核人员" placeholder="搜索管理员姓名或账号" value={q} onChange={e => { setQ(e.target.value); setCursor(""); }} />
    <div className="max-h-32 overflow-y-auto rounded-md border p-2 text-sm">
      {error ? <span role="alert">{error}</span> : !result ? "读取人员中…" : options.length === 0 ? "没有匹配的可用人员" :
        options.map(person => <label key={str(person.id)} className="flex items-center gap-2 py-1">
          <input type="checkbox" aria-label={'选择审核人员 ' + (str(person.name) || str(person.id)) + '（' + str(person.id) + '）'} checked={selected.includes(str(person.id))} onChange={() => set(single ? [str(person.id)] : selected.includes(str(person.id)) ? selected.filter(v => v !== person.id) : [...selected, str(person.id)])} />
          {str(person.name) || str(person.id)} <span className="text-muted-foreground">{str(person.id)}</span>
        </label>)}
    </div>
    <div className="flex gap-2">{cursor && <Button type="button" variant="link" size="sm" onClick={() => setCursor("")}>返回首批</Button>}
      {result?.next_cursor && <Button type="button" variant="link" size="sm" onClick={() => setCursor(str(result.next_cursor))}>更多人员</Button>}</div>
  </div>;
}

