import { object, rows, str, type Row } from '../../../live/infra/api'
import { DemoFailure } from './state'
// Local demo of GET /admin/v1/product/work-orders/workload[/:admin_id], derived from the demo orders' own audit history.
// Only actors that appear in that history are listed; there is no invented crew.
type Event = { [key: string]: unknown; order: Row; actor?: unknown; at?: unknown; event?: unknown; conclusion?: unknown }
const doing = ['check', 'check_issue', 'check_resolved', 'decide']
const acting = ['claim', ...doing]
const shanghaiDay = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10)
const dayMs = 86400_000
const valid = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
function range(query: URLSearchParams) {
  const today = shanghaiDay(Date.now())
  const to = query.get('to') || today
  const from = query.get('from') || shanghaiDay(Date.parse(to + 'T00:00:00Z') - 6 * dayMs)
  const bad = (message: string) => new DemoFailure(message, 400, 'invalid_range')
  if (!valid(from) || !valid(to)) throw bad('日期须为 YYYY-MM-DD。')
  const span = (Date.parse(to) - Date.parse(from)) / dayMs
  if (span < 0 || span > 30) throw bad('日期范围须为 1 至 31 天。')
  if (to > today) throw bad('结束日期不能晚于今天。')
  return { from, to, days: Array.from({ length: span + 1 }, (_, i) => shanghaiDay(Date.parse(from + 'T00:00:00Z') + i * dayMs)) }
}
export function demoWorkload(orders: Row[], query: URLSearchParams, admin?: string): Row {
  const { from, to, days } = range(query), source = query.get('source') || ''
  const scoped = orders.filter(o => !source || o.source === source)
  const events = scoped.flatMap(o => rows(o.history).map((h): Event => ({ ...h, order: o })))
    .filter(e => e.actor && days.includes(shanghaiDay(Date.parse(str(e.at)))))
  const people = new Set<string>([...events.filter(e => acting.includes(str(e.event))).map(e => str(e.actor)),
    ...scoped.filter(o => o.state === 'assigned' && o.assignee).map(o => str(o.assignee))])
  const build = (id: string): Row => {
    const mine = events.filter(e => e.actor === id && acting.includes(str(e.event))).sort((a, b) => str(a.at).localeCompare(str(b.at)))
    const held = scoped.filter(o => o.state === 'assigned' && o.assignee === id)
    const daily = days.map(day => {
      const on = mine.filter(e => shanghaiDay(Date.parse(str(e.at))) === day)
      let active = 0, start = 0, last = 0
      for (const e of on) {
        const at = Date.parse(str(e.at))
        if (last && at - last > 15 * 60_000) { active += last + 5 * 60_000 - start; start = 0 }
        if (!start) start = at
        last = at
      }
      if (last) active += last + 5 * 60_000 - start
      return { day, handled: new Set(on.filter(e => doing.includes(str(e.event))).map(e => e.order.id)).size,
        decided: new Set(on.filter(e => e.event === 'decide').map(e => e.order.id)).size, active_seconds: Math.round(active / 1000), holding_end: 0 }
    })
    const decisions = mine.filter(e => e.event === 'decide')
    const count = (c: string) => new Set(decisions.filter(e => e.conclusion === c).map(e => e.order.id)).size
    return { admin_id: id, conclusions: { approved: count('approved'), rejected: count('rejected'), upheld: count('upheld'), dismissed: count('dismissed') },
      check_issues: mine.filter(e => e.event === 'check_issue').length, transferred_in: 0, transferred_out: 0,
      holding: held.length, oldest_holding_since: held.map(o => str(o.created_at)).sort()[0] ?? null, exception: 0,
      duration_median_seconds: null, duration_p90_seconds: null, daily }
  }
  const list = [...people].sort().map(build)
  if (admin) {
    const person = list.find(p => p.admin_id === admin)
    if (!person) throw new DemoFailure('人员不在可见范围内。', 404, 'not_found')
    const handled = events.filter(e => e.actor === admin && doing.includes(str(e.event)))
    const keys = [...new Set(handled.map(e => shanghaiDay(Date.parse(str(e.at))) + '|' + e.order.source + '|' + e.order.id))]
    const bySource = new Map<string, number>()
    for (const key of keys) { const [day, src] = key.split('|'); bySource.set(day + '|' + src, (bySource.get(day + '|' + src) ?? 0) + 1) }
    return { range: { from, to, time_zone: 'Asia/Shanghai' }, person,
      by_source: [...bySource].sort().map(([k, n]) => ({ day: k.split('|')[0], source: k.split('|')[1], handled: n })),
      holding: scoped.filter(o => o.state === 'assigned' && o.assignee === admin).slice(0, 20)
        .map(o => ({ id: o.id, source: o.source, display_title: o.display_title, assigned_at: o.created_at })),
      recent: events.filter(e => e.actor === admin && acting.includes(str(e.event))).sort((a, b) => str(b.at).localeCompare(str(a.at))).slice(0, 20)
        .map(e => ({ order_id: e.order.id, title: e.order.display_title, event: str(e.event), at: str(e.at), conclusion: e.conclusion ? str(e.conclusion) : null })) }
  }
  const sum = (pick: (p: Row) => number) => list.reduce((n, p) => n + pick(p), 0)
  const handled = (p: Row) => rows(p.daily).reduce((n, d) => n + Number(d.handled), 0)
  return { range: { from, to, time_zone: 'Asia/Shanghai' }, active_gap_minutes: 15, active_tail_minutes: 5,
    totals: { handled: sum(handled), decided: sum(p => rows(p.daily).reduce((n, d) => n + Number(d.decided), 0)), holding: sum(p => Number(p.holding)),
      exception: 0, duration_median_seconds: null, active_seconds: sum(p => rows(p.daily).reduce((n, d) => n + Number(d.active_seconds), 0)),
      oldest_holding_since: list.map(p => str(p.oldest_holding_since)).filter(Boolean).sort()[0] ?? null },
    days: days.map((day, i) => ({ day, handled: list.reduce((n, p) => n + Number(object(rows(p.daily)[i]).handled), 0),
      active_seconds: list.reduce((n, p) => n + Number(object(rows(p.daily)[i]).active_seconds), 0) })),
    people: list.map(p => ({ ...p, handled: handled(p), decided: rows(p.daily).reduce((n, d) => n + Number(d.decided), 0),
      active_seconds: rows(p.daily).reduce((n, d) => n + Number(d.active_seconds), 0) })) }
}
