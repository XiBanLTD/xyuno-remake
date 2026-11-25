import { expect, test } from 'vitest'
import { seedOperations } from '../demo/commerce'
import { demoOverviewProduct } from '../demo/overview'
import { demoWorkflowsProduct } from '../demo/workflows'
import type { DemoContext, DemoDb } from '../demo/state'
import { rows, type Row } from '../live/api'

function fixture() {
  const db: DemoDb = { tables: {} }
  seedOperations(db)
  function request(path: string, body?: Row) {
    const [resource, search] = path.split('?')
    const ctx: DemoContext = { db, token: 'demo-root-token', segments: resource.split('/'), query: new URLSearchParams(search),
      method: body ? 'POST' : 'GET', body: body ?? {}, operationKey: '' }
    return (demoWorkflowsProduct(ctx) ?? demoOverviewProduct(ctx))!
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
  expect(decide(3).state).toBe('completed')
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
