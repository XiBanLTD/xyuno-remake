import { expect, test } from 'vitest'
import { demoCommerce, seedOperations } from './fixtures/demo/commerce'
import { demoOverviewProduct } from './fixtures/demo/overview'
import { demoOrderApproval, demoWorkflowsProduct } from './fixtures/demo/workflows'
import type { DemoContext, DemoDb } from './fixtures/demo/state'
import { rows, type Row } from '../live/infra/api'

function fixture() {
  const db: DemoDb = { tables: {} }
  seedOperations(db)
  function request(path: string, body?: Row) {
    const [resource, search] = path.split('?')
    const ctx: DemoContext = { db, token: 'demo-root-token', segments: resource.split('/'), query: new URLSearchParams(search),
      method: body ? 'POST' : 'GET', body: body ?? {}, operationKey: '' }
    return (demoWorkflowsProduct(ctx) ?? demoOverviewProduct(ctx) ?? demoCommerce(ctx))!
  }
  return { request, tables: db.tables }
}

test('发布审核必须完成必查项、解决问题并使用最新版本，成功后源记录与下一条待办同步', () => {
  const { request, tables } = fixture()
  const route = 'work-orders/order-publication/'
  const decide = (revision: number) => request(route + 'decide', {revision, conclusion: 'approved', age_rating: 'general'})
  expect(() => decide(1)).toThrow('检查项')
  request(route + 'check', {revision: 1, check_id: 'evidence', outcome: 'issue', reason: '待核实'})
  expect(() => decide(2)).toThrow('检查项')
  request(route + 'check', {revision: 2, check_id: 'evidence', outcome: 'pass'})
  expect(() => decide(2)).toThrow('记录已变化')
  const approved=decide(3)
  expect(approved.state).toBe('completed')
  const approvedAt=rows(approved.history).find(entry=>entry.event==='decide')?.at
  expect(approved.approved_at).toBe(approvedAt)
  expect(rows(request('work-orders').items).find(order=>order.id===approved.id)?.approved_at).toBe(approvedAt)
  expect(request('reviews/'+tables.reviews[0].id).approved_at).toBe(approvedAt)
  expect(rows(request('reviews').items)[0].approved_at).toBe(approvedAt)
  expect(tables.reviews[0].status).toBe('approved')
  expect(tables.publications[0].id).toBe(tables.reviews[0].publication_id)
  expect(rows(request('work-orders?queue=mine&limit=1&tenant_id=demo').items)[0].id).toBe('order-creator')
  expect(request('work-orders?tenant_id=another').total).toBe(0)
})

test('热门卡片与推流列表共用作品和热度，调整权重后可查操作记录', () => {
  const { request } = fixture()
  const first = rows(request('dashboard').cards_top)[0]
  expect(first.id).toBe('publication-1')
  expect(Number(first.heat)).toBeGreaterThan(0)
  expect(request('dashboard?view=push&push_q=无匹配作品').push_total).toBe(0)
  request('dashboard/push-weights', {publication_ids: ['publication-1'], action: 'boost', multiplier_bps: 20000, expires_in: '7d', reason: '运营专题'})
  expect(rows(request('dashboard').cards_top)[0].heat).toBe(Number(first.heat) * 2)
  const push = request('dashboard?view=push')
  expect(rows(push.works)[0].multiplier).toBe(2)
  expect(rows(push.audits)[0].reason).toBe('运营专题')
})


test('通过时间只采用 approved 决定的审计时间，完成、驳回、举报成立或更新不构成通过', () => {
  const at='2026-11-23T02:10:00Z'
  const history=[{event:'decide',conclusion:'approved',at},{event:'completed',at:'2026-11-24T03:00:00Z'}]
  expect(demoOrderApproval({state:'unknown',conclusion:'approved',history}).approved_at).toBe(at)
  for(const conclusion of [undefined,'rejected','upheld','dismissed']) {
    expect(demoOrderApproval({state:'completed',conclusion,history,updated_at:at}).approved_at).toBeNull()
  }
  expect(demoOrderApproval({state:'completed',conclusion:'approved',history:[],updated_at:at}).approved_at).toBeNull()
})
test('人员工作量演示接口按北京时间汇总本人的检查与决定，并校验日期范围与人员范围', () => {
  const { request } = fixture()
  const route = 'work-orders/order-publication/'
  request(route + 'check', {revision: 1, check_id: 'evidence', outcome: 'pass'})
  const crew = request('work-orders/workload')
  const root = rows(crew.people).find(p => p.admin_id === 'root')!
  expect(rows(crew.days)).toHaveLength(7)
  expect(root.handled).toBe(1)
  expect(rows(root.daily).at(-1)).toMatchObject({handled: 1, decided: 0})
  expect(Number(rows(root.daily).at(-1)!.active_seconds)).toBeGreaterThanOrEqual(300)
  expect(request('work-orders/workload/root').person).toMatchObject({admin_id: 'root'})
  expect(() => request('work-orders/workload/nobody')).toThrow('人员不在可见范围内')
  expect(() => request('work-orders/workload?from=2026-01-01&to=2026-12-31')).toThrow('1 至 31 天')
  expect(rows(request('work-orders/workload?source=creator').people).every(p => p.admin_id !== 'root' || p.handled === 0)).toBe(true)
})

test('个人处理和审核队列以本人审计事件及北京时间筛选，工单去重且不受当前归属影响',()=>{
  const {request,tables}=fixture()
  request('work-orders')
  tables['work-orders']=tables['work-orders'].slice(0,4).map((o,i)=>({...o,id:String(i),state:'superseded',assignee:'other',history:[
    {event:i===0?'check_issue':i===1?'decide':i===2?'check_resolved':'decide',actor:i===3?'other':'root',at:i===2?'2026-11-19T16:00:00Z':'2026-11-19T15:59:59Z'},
    ...(i===0?[{event:'check',actor:'root',at:'2026-11-19T15:59:59Z'}]:[]),
  ]}))
  const ids=(queue:string,day:string)=>rows(request(`work-orders?queue=${queue}&activity_date=${day}`).items).map(o=>o.id)
  expect(ids('handled','2026-11-19')).toEqual(['0','1'])
  expect(ids('reviewed','2026-11-19')).toEqual(['1'])
  expect(ids('handled','2026-11-20')).toEqual(['2'])
  expect(ids('reviewed','2026-11-20')).toEqual([])
})
