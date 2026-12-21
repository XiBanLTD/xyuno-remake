import { useBackSearch } from "../../shared/back-link";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { ListPagination, useUrlListPaging } from "../../shared/lists/list-pagination";
import { toast } from "sonner";
import { useAdmin } from "../../auth/session";
import { useAdminTarget } from "../../infra/target";
import { useResourceRead } from "../../infra/resource";
import { alertNoticesPath, mayFollowAlerts } from "../security-audit/alert-access";
// The alert list and its settings dialog load only for operators who follow alerts.
const AlertNotices = lazy(async () => ({ default: (await import("../security-audit/alert-subscription")).AlertNotices }));
import { useLocalListPaging } from "../../shared/lists/local-list-paging";
import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Icon } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { adminRequest, apiPath, rows, str, type Row } from "../../infra/api";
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
  /** Unread total across all notices when the server keeps read marks; otherwise among loaded ones. */
  unreadCount: number;
  /** v1 keeps read marks on the server; v0 only within this page session. */
  persisted: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  isUnread: (item: Row) => boolean;
  markRead: (items: Row[]) => void;
  markAllRead: () => Promise<void>;
  /** Subscribed security alerts, only for operators who may review them. */
  alerts?: ReturnType<typeof useResourceRead>;
};
const Context = createContext<WorkbenchState | null>(null);
export function WorkbenchProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { token, profile } = useAdmin();
  const persisted = useAdminTarget().version === "v1";
  const followsAlerts = persisted && mayFollowAlerts(profile);
  const alertRead = useResourceRead(followsAlerts ? alertNoticesPath : "", true);
  const alerts = followsAlerts ? alertRead : undefined;
  // Marks the server has confirmed since the last workbench read; cleared once a fresh read reflects them.
  const [read, setRead] = useState<Set<string>>(() => new Set());
  const [readBefore, setReadBefore] = useState<string>();
  const resource = useResource("product/work-orders/workbench", true);
  const { refresh } = resource;
  const snapshot = resource.page;
  useEffect(() => { if (persisted) { setRead(new Set()); setReadBefore(undefined); } }, [snapshot, persisted]);
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) { refresh(); alerts?.refresh(); }
    wasActive.current = active;
  }, [active, refresh]);
  const notices = rows(resource.page?.messages);
  const isUnread = (item: Row) => item.read !== true && !read.has(noticeKey(item))
    && !(readBefore && Date.parse(str(item.at)) <= Date.parse(readBefore));
  const confirm = (items: Row[]) => setRead(previous => new Set([...previous, ...items.map(noticeKey)]));
  // A failed mark leaves the notice unread; nothing is shown as read before the server accepts it.
  function markRead(items: Row[]) {
    const unread = items.filter(isUnread);
    if (!unread.length) return;
    if (!persisted) return confirm(unread);
    void adminRequest(token, "product/work-orders/notices/read", "POST", { items: unread.map(item => ({ order_id: str(item.order_id), event: str(item.event), at: str(item.at) })) })
      .then(() => { confirm(unread); refresh(); }, cause => { toast.error("未能标记已读：" + (cause as Error).message); });
  }
  // Marks up to the newest loaded notice, so notices arriving afterwards stay unread.
  async function markAllRead() {
    const newest = str(notices[0]?.at);
    if (!newest) return;
    if (!persisted) return confirm(notices);
    try {
      await adminRequest(token, "product/work-orders/notices/read", "POST", { before: newest });
      setReadBefore(newest); refresh();
    } catch (cause) { toast.error("未能全部标为已读：" + (cause as Error).message); }
  }
  const serverUnread = snapshot?.unread_count;
  const unreadCount = persisted && typeof serverUnread === "number"
    ? (readBefore ? notices.filter(isUnread).length : Math.max(0, serverUnread - notices.filter(item => item.read !== true && read.has(noticeKey(item))).length))
    : notices.filter(isUnread).length;
  return <Context.Provider value={{ resource, notices, unreadCount, persisted, open, setOpen, markRead, markAllRead, isUnread, alerts }}>{children}</Context.Provider>;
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
  const { resource, notices, open, setOpen, unreadCount, alerts } = usePersonalWorkbench();
  const alertUnread = Number(alerts?.data?.unread_count ?? 0);
  const count = unreadCount + alertUnread;
  return <Popover open={open} onOpenChange={setOpen}><PopoverTrigger asChild>
    <Button size="icon" variant="ghost" className="relative" aria-label={count ? `工单消息，${count} 条未读` : "工单消息"}>
      <Icon name="bell" />{count > 0 && <span className="absolute end-0 top-0 rounded-full bg-primary px-1 text-[10px] leading-4 text-primary-foreground">{count}</span>}
    </Button></PopoverTrigger><PopoverContent align="end" aria-label="工单消息面板" className="w-80 max-w-[calc(100vw-1rem)] p-3">
      <h2 className="px-2 pb-2 font-semibold">最近工单消息</h2>
      {resource.page && resource.error && <ReadFeedback error={resource.error} refresh={resource.refresh} />}
      {!resource.page ? <ReadFeedback error={resource.error} refresh={resource.refresh} /> : notices.length
        ? <NoticeList items={notices.slice(0, 4)} onOpen={() => setOpen(false)} />
        : <p className="px-2 py-4 text-sm text-muted-foreground">暂无与你有关的工单提醒。</p>}
      {alertUnread > 0 && <p className="mt-2 rounded-md bg-muted px-2 py-1.5 text-sm">安全告警 {alertUnread} 条未读</p>}
      <Button variant="outline" className="mt-2 w-full" asChild><Link to="/messages" search={{}} onClick={() => setOpen(false)}>查看消息中心</Link></Button>
    </PopoverContent></Popover>;
}
export function MessageCenter() {
  const { resource, notices, unreadCount, persisted, markAllRead, alerts } = usePersonalWorkbench();
  const [routeQuery, patchQuery] = useQuery();
  const filter = routeQuery.msg_filter || "all", query = routeQuery.q || "";
  const setFilter = (value: string) => patchQuery({ msg_filter: value === "all" ? undefined : value, cursor: undefined });
  const [draft, setDraft] = useState(query);
  useEffect(() => { setDraft(current => current.trim() === query ? current : query); }, [query]);
  useEffect(() => {
    if (draft.trim() === query) return;
    const timer = setTimeout(() => patchQuery({ q: draft.trim() || undefined, cursor: undefined }), 300);
    return () => clearTimeout(timer);
  }, [draft, query]);
  const [marking, setMarking] = useState(false);
  const markAll = async () => { setMarking(true); try { await markAllRead(); } finally { setMarking(false); } };
  const actions = <>
    <Button variant="outline" asChild><Link to="/" search={{}}>返回工作台</Link></Button>
    <Button disabled={marking || unreadCount === 0} onClick={() => void markAll()}>全部标为已读</Button>
  </>;
  const controls = <div className="flex flex-wrap items-center gap-2">
    <SelectControl aria-label="筛选工单消息" className={selectClass} value={filter} onValueChange={e => setFilter(e)}>
      <option value="all">全部消息</option><option value="unread">未读消息</option>
      {Object.entries(noticeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </SelectControl>
    <Input className="h-8 w-56 min-w-0 max-w-full" type="search" aria-label="搜索工单消息" placeholder="搜索标题或工单编号" value={draft} onChange={e => setDraft(e.target.value)} />
  </div>;
  return persisted ? <>{alerts && <Suspense fallback={null}><AlertNotices resource={alerts} /></Suspense>}<ServerMessages filter={filter} query={query} actions={actions} controls={controls} /></>
    : <LocalMessages resource={resource} notices={notices} filter={filter} query={query} actions={actions} controls={controls} />;
}

/** v1: the full notice history, filtered and paged on the server. */
function ServerMessages({ filter, query, actions, controls }: { filter: string; query: string; actions: ReactNode; controls: ReactNode }) {
  const [routeQuery, patchQuery] = useQuery();
  const paging = useUrlListPaging(JSON.stringify([filter, query]), routeQuery, patchQuery);
  const params = new URLSearchParams({ limit: String(paging.pageSize) });
  if (paging.cursor) params.set("cursor", paging.cursor);
  if (filter === "unread") params.set("unread", "1"); else if (filter !== "all") params.set("event", filter);
  if (query) params.set("q", query);
  const list = useResource(apiPath("product/work-orders/notices", params), true);
  const items = rows(list.page?.items);
  const next = str(list.page?.next_cursor);
  const filtered = filter !== "all" || !!query;
  return <ListPage
    pagination={list.page && <ListPagination page={paging.page} lastVisitedPage={paging.lastVisitedPage} onPageChange={paging.goToPage} pageSize={paging.pageSize}
      onPageSizeChange={paging.setPageSize} hasPrevious={paging.hasPrevious} onPrevious={paging.previous} hasNext={!!next} onNext={() => paging.next(next)}
      count={items.length} loading={list.loading} />}
    filters={<ListToolbar actions={actions} embedded refresh={list.refresh} loading={list.loading}>{controls}</ListToolbar>}>
    {list.page && list.error && <ReadFeedback error={list.error} refresh={list.refresh} />}
    {!list.page ? <ReadFeedback error={list.error} refresh={list.refresh} /> : items.length
      ? <NoticeList items={items} /> : <p className="py-6 text-sm text-muted-foreground">{filtered ? "没有符合条件的消息。" : "暂无与你有关的工单提醒。"}</p>}
  </ListPage>;
}

/** v0: only the notices in the workbench snapshot, with read marks kept in this page session. */
function LocalMessages({ resource, notices, filter, query, actions, controls }: { resource: ReturnType<typeof useResource>; notices: Row[]; filter: string; query: string; actions: ReactNode; controls: ReactNode }) {
  const { isUnread } = usePersonalWorkbench();
  const search = query.trim().toLowerCase();
  const items = notices.filter(item =>
    (filter === "all" || (filter === "unread" ? isUnread(item) : item.event === filter)) &&
    [item.title, item.order_id].some(value => str(value).toLowerCase().includes(search)));
  const paging = useLocalListPaging(items, JSON.stringify([query, filter]));
  return <ListPage
    pagination={resource.page && <ListPagination {...paging.pagination} count={paging.items.length} />}
    filters={<ListToolbar actions={actions} embedded refresh={resource.refresh} loading={resource.loading}>{controls}</ListToolbar>}>
      <p role="note" className="rounded-md border bg-muted/30 p-3 text-sm">旧环境的已读状态保留在当前页面会话，刷新页面后会重置。</p>
      {resource.page && resource.error && <ReadFeedback error={resource.error} refresh={resource.refresh} />}
      {!resource.page ? <ReadFeedback error={resource.error} refresh={resource.refresh} /> : items.length
        ? <NoticeList items={paging.items} /> : <p className="py-6 text-sm text-muted-foreground">{notices.length ? "没有符合条件的消息。" : "暂无与你有关的工单提醒。"}</p>}
    </ListPage>;
}
