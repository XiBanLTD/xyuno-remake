import { useBackSearch } from "../../shared/back-link";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { ListPagination } from "../../shared/lists/list-pagination";
import { useLocalListPaging } from "../../shared/lists/local-list-paging";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Icon } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { rows, str, type Row } from "../../infra/api";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ListPage } from "@xinyuzhou/admin-ui";
import { date, ReadFeedback, selectClass, useResource } from "../workflows/shared";
import { useQuery } from "../../infra/query";

const noticeLabels: Record<string, string> = {
  assigned: "已分配给我", transferred_in: "已转派给我", transferred_out: "已从我转出",
  failed: "执行失败", unknown: "执行结果待核实",
};
function noticeKey(item: Row) {
  return JSON.stringify([item.order_id, item.event, item.at]);
}
type WorkbenchState = {
  resource: ReturnType<typeof useResource>;
  notices: Row[];
  open: boolean;
  setOpen: (open: boolean) => void;
  isUnread: (item: Row) => boolean;
  markRead: (items: Row[]) => void;
};
const Context = createContext<WorkbenchState | null>(null);
export function WorkbenchProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<Set<string>>(() => new Set());
  const resource = useResource("product/work-orders/workbench", true);
  const { refresh } = resource;
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) refresh();
    wasActive.current = active;
  }, [active, refresh]);
  const notices = rows(resource.page?.messages);
  function markRead(items: Row[]) {
    setRead(previous => new Set([...previous, ...items.map(noticeKey)]));
  }
  return <Context.Provider value={{ resource, notices, open, setOpen, markRead, isUnread: item => !read.has(noticeKey(item)) }}>{children}</Context.Provider>;
}
export function usePersonalWorkbench() {
  const state = useContext(Context);
  if (!state) throw new Error("个人工作台需要已登录的工作台上下文。");
  return state;
}

function NoticeList({ items, onOpen }: { items: Row[]; onOpen?: () => void }) {
  const { isUnread, markRead } = usePersonalWorkbench();
  const back = useBackSearch("消息中心");
  return <ul className="divide-y">{items.map(item => {
    const id = str(item.order_id);
    return <li key={noticeKey(item)}><Link to="/$module" params={{ module: "work-orders" }} search={{ record: id, ...(onOpen ? {} : back) }}
      onClick={() => { markRead([item]); onOpen?.(); }}
      className="grid min-w-0 gap-1 rounded px-2 py-2.5 hover:bg-muted focus-visible:outline-ring">
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-medium">{isUnread(item) && <span aria-label="未读" className="size-1.5 rounded-full bg-primary" />}
          {noticeLabels[str(item.event)] || str(item.event)}</span>
        <time className="text-xs text-muted-foreground" dateTime={str(item.at)}>{date(item.at)}</time>
      </span>
      <span className="truncate text-sm text-muted-foreground">{str(item.title).trim() || "工单 #" + id.slice(0, 8)}</span>
    </Link></li>;
  })}</ul>;
}
export function MessageBell() {
  const { resource, notices, open, setOpen, isUnread } = usePersonalWorkbench();
  const count = notices.filter(isUnread).length;
  return <Popover open={open} onOpenChange={setOpen}><PopoverTrigger asChild>
    <Button size="icon" variant="ghost" className="relative" aria-label={count ? `工单消息，${count} 条未读` : "工单消息"}>
      <Icon name="bell" />{count > 0 && <span className="absolute end-0 top-0 rounded-full bg-primary px-1 text-[10px] leading-4 text-primary-foreground">{count}</span>}
    </Button></PopoverTrigger><PopoverContent align="end" aria-label="工单消息面板" className="w-80 max-w-[calc(100vw-1rem)] p-3">
      <h2 className="px-2 pb-2 font-semibold">最近工单消息</h2>
      {resource.page && resource.error && <ReadFeedback error={resource.error} refresh={resource.refresh} />}
      {!resource.page ? <ReadFeedback error={resource.error} refresh={resource.refresh} /> : notices.length
        ? <NoticeList items={notices.slice(0, 4)} onOpen={() => setOpen(false)} />
        : <p className="px-2 py-4 text-sm text-muted-foreground">暂无与你有关的工单提醒。</p>}
      <Button variant="outline" className="mt-2 w-full" asChild><Link to="/messages" search={{}} onClick={() => setOpen(false)}>查看消息中心</Link></Button>
    </PopoverContent></Popover>;
}
export function MessageCenter() {
  const { resource, notices, isUnread, markRead } = usePersonalWorkbench();
  const [routeQuery, patchQuery] = useQuery();
  const filter = routeQuery.msg_filter || "all", query = routeQuery.q || "";
  const setFilter = (value: string) => patchQuery({ msg_filter: value === "all" ? undefined : value });
  const setQuery = (value: string) => patchQuery({ q: value || undefined });
  const search = query.trim().toLowerCase();
  const items = notices.filter(item =>
    (filter === "all" || (filter === "unread" ? isUnread(item) : item.event === filter)) &&
    [item.title, item.order_id, noticeLabels[str(item.event)]].some(value => str(value).toLowerCase().includes(search)));
  const paging = useLocalListPaging(items, JSON.stringify([query, filter]));
  return <ListPage
    pagination={resource.page && <ListPagination {...paging.pagination} count={paging.items.length} />}
    filters={<ListToolbar actions={<>
      <Button variant="outline" asChild><Link to="/" search={{}}>返回工作台</Link></Button>
      <Button disabled={!notices.some(isUnread)} onClick={() => markRead(notices)}>全部标为已读</Button>
    </>} embedded refresh={resource.refresh} loading={resource.loading}>
        <div className="flex flex-wrap items-center gap-2">
        <SelectControl aria-label="筛选工单消息" className={selectClass} value={filter} onValueChange={e => setFilter(e)}>
          <option value="all">全部消息</option><option value="unread">未读消息</option>
          {Object.entries(noticeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SelectControl>
        <Input className="h-8 w-56 min-w-0 max-w-full" type="search" aria-label="搜索工单消息" placeholder="搜索标题、工单编号或提醒" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
      </ListToolbar>}>
      <p role="note" className="rounded-md border bg-muted/30 p-3 text-sm">已读状态保留在当前页面会话，刷新页面后会重置。</p>
      {resource.page && resource.error && <ReadFeedback error={resource.error} refresh={resource.refresh} />}
      {!resource.page ? <ReadFeedback error={resource.error} refresh={resource.refresh} /> : items.length
        ? <NoticeList items={paging.items} /> : <p className="py-6 text-sm text-muted-foreground">{notices.length ? "没有符合条件的消息。" : "暂无与你有关的工单提醒。"}</p>}
    </ListPage>;
}
