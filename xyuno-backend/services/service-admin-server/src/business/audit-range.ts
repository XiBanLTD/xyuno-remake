import type { Principal } from "../ports/bootstrap.js";
import type {
  AuditRangeRepository,
  AuditRange,
  AuditAggregate,
  AuditCursor,
} from "../ports/audit.js";
import { ManagementFailure } from "./errors.js";
import { auditSortFields } from '../ports/audit.js';
import { listValues } from './list-filters.js';
import { listSort } from './list-sort.js';
const dayMs = 86400000;
const day = (time: number) =>
  new Date(time + 8 * 3600000).toISOString().slice(0, 10);
function date(value: string | undefined): number {
  const time = Date.parse((value ?? "") + "T00:00:00+08:00");
  if (
    !value ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(time) ||
    day(time) !== value
  )
    throw new ManagementFailure("invalid", "请选择有效的起止日期。");
  return time;
}
function totals(items: AuditAggregate[]) {
  const daily = new Map<string, Record<string, number>>(),
    targets = new Map<string, number>(),
    states = new Map<string, number>();
  for (const item of items) {
    if (item.kind === "target")
      targets.set(
        item.target ?? "",
        (targets.get(item.target ?? "") ?? 0) + item.count,
      );
    else {
      const key = item.day!,
        status = item.status ?? "unknown";
      const row = daily.get(key) ?? {};
      row[status] = (row[status] ?? 0) + item.count;
      daily.set(key, row);
      states.set(status, (states.get(status) ?? 0) + item.count);
    }
  }
  return {
    daily,
    states,
    targets,
    total: [...states.values()].reduce((sum, n) => sum + n, 0),
  };
}
export class AuditRangeService {
  constructor(private readonly repository: AuditRangeRepository) {}
  async read(actor: Principal, query: ReadonlyMap<string, string>) {
    if (!["superadmin", "dealer"].includes(actor.role))
      throw new ManagementFailure("forbidden", "设备不能调用管理接口。");
    const start = date(query.get("from")),
      finish = date(query.get("to")) + dayMs,
      days = (finish - start) / dayMs;
    if (days < 1 || days > 366)
      throw new ManagementFailure(
        "invalid",
        "起止日期顺序不正确，统计区间最多 366 天。",
      );
    const asOf = query.get("as_of")
      ? Date.parse(query.get("as_of")!)
      : Date.now();
    if (!Number.isFinite(asOf) || asOf > Date.now() + 1000)
      throw new ManagementFailure("invalid", "统计读取时间无效。");
    const range: AuditRange = {
      order: listSort(query.get('sort'), auditSortFields),
      from: new Date(start).toISOString(),
      to: new Date(Math.min(finish, asOf)).toISOString(),
    };
    for (const key of ["status", "target", "q"] as const) {
      const value = query.get(key);
      if (value !== undefined) {
        if (value.length > 1024)
          throw new ManagementFailure("invalid", "筛选内容过长。");
        range[key] = value;
      }
    }
    const statuses = listValues(query.get("statuses"));
    if (statuses.length) range.statuses = statuses;
    const owner = actor.role === "superadmin" ? undefined : actor.id;
    const current = totals(await this.repository.aggregate(owner, range));
    const metadata = {
      from: day(start),
      to: day(finish - dayMs),
      as_of: new Date(asOf).toISOString(),
      total: current.total,
      complete: true,
    };
    if (query.get("mode") === "summary") {
      const compare = query.get("compare") !== "false";
      const priorRange = {
        ...range,
        from: new Date(start - days * dayMs).toISOString(),
        to: new Date(Math.min(finish, asOf) - days * dayMs).toISOString(),
      };
      const previous = totals(
        compare ? await this.repository.aggregate(owner, priorRange) : [],
      );
      const series = Array.from({ length: days }, (_, i) => {
        const date = day(start + i * dayMs),
          priorDate = day(start + (i - days) * dayMs);
        const states = current.daily.get(date) ?? {};
        return {
          date,
          states,
          previous_states: compare
            ? (previous.daily.get(priorDate) ?? {})
            : null,
          count: Object.values(states).reduce((sum, n) => sum + n, 0),
          previous: compare
            ? Object.values(previous.daily.get(priorDate) ?? {}).reduce(
                (sum, n) => sum + n,
                0,
              )
            : null,
        };
      });
      return {
        ...metadata,
        series,
        previous_total: compare ? previous.total : null,
        previous_from: day(start - days * dayMs),
        previous_to: day(start - dayMs),
        statuses: [...current.states].map(([status, count]) => ({
          status,
          count,
        })),
        previous_statuses: [...previous.states].map(([status, count]) => ({
          status,
          count,
        })),
        ranking: [...current.targets]
          .map(([target, count]) => ({ target, count }))
          .sort(
            (a, b) => b.count - a.count || a.target.localeCompare(b.target),
          ),
      };
    }
    const limit = Number(query.get("limit") ?? 50);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new ManagementFailure("invalid", "分页大小必须在 1–200 之间。");
    let cursor: AuditCursor | undefined;
    if (query.has("cursor")) {
      try {
        const parsed = JSON.parse(
          Buffer.from(query.get("cursor")!, "base64url").toString("utf8"),
        );
        if (
          (parsed.sort ?? undefined) !== query.get('sort') || parsed.statuses !== range.statuses?.join(',') ||
          (range.order && (typeof parsed.value !== 'string' || parsed.value.includes('\0'))) ||
          typeof parsed.created_at !== "string" ||
          !Number.isFinite(Date.parse(parsed.created_at)) ||
          typeof parsed.sort_key !== "string" ||
          parsed.sort_key.length > 1024 || parsed.sort_key.includes("\0")
        )
          throw Error();
        cursor = parsed;
      } catch {
        throw new ManagementFailure("invalid", "分页游标无效，请重新查询。");
      }
    }
    const records = await this.repository.page(owner, range, cursor, limit + 1);
    const field = range.order?.field ?? 'created_at';
    const sign = range.order?.direction === 'asc' ? 1 : -1;
    records.sort((a,b) => sign * (
      Buffer.compare(Buffer.from(a[field] ?? ''), Buffer.from(b[field] ?? '')) ||
      Buffer.compare(Buffer.from(a.sort_key), Buffer.from(b.sort_key))
    ));
    const items = records.slice(0, limit),
      last = items.at(-1),
      hasMore = records.length > limit;
    return {
      ...metadata,
      ...(query.get('with_filter_options') === '1' && {
        statuses: [...((range.statuses || range.status)
          ? totals(await this.repository.aggregate(owner,{...range,statuses:undefined,status:undefined}))
          : current).states.keys()].sort(),
      }),
      items: items.map(({ sort_key, ...item }) => item),
      has_more: hasMore,
      next_cursor:
        hasMore && last
          ? Buffer.from(
              JSON.stringify({
                ...(range.order && {sort: query.get('sort'), value: last[field] ?? ''}),
                statuses: range.statuses?.join(','),
                created_at: last.created_at,
                sort_key: last.sort_key,
              }),
            ).toString("base64url")
          : null,
    };
  }
}
