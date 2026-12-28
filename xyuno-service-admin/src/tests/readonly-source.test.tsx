// @vitest-environment jsdom
import '../../../xyuno-business-admin/src/tests/ui-controls'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { invalidateReadSnapshots } from '@xinyuzhou/admin-ui'
import { ModulePage } from '../features/module-page'
import { modules } from '../app/modules'
import { AdminClient } from '../api/client'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
const client = new AdminClient('/platform-api', 'readonly-fixture')
client.request = request
vi.mock('../api/session', () => ({ useSession: () => ({ platform: client, control: client,
  bootstrap: { principal: { role: 'superadmin' }, settings: {} }, preview: false }) }))
let unmount: (() => Promise<void>) | undefined
afterEach(async () => { await unmount?.(); invalidateReadSnapshots(); request.mockReset() })

it('marks simulated lists and removes binding mutations from read-only records', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  unmount = async () => { await act(async () => root.unmount()); host.remove() }
  request.mockResolvedValue({ source_scope: { source: 'SIMULATED', readonly: true }, items: [
    { id: 'simulation-1', device_id: 'sim-device', voice: '模拟音色', status: 'pending_reconcile' },
  ] })
  await act(async () => root.render(<ModulePage module={modules.find(module => module.id === 'bindings')!}/>))
  expect(host.textContent).toContain('模拟只读')
  expect(host.textContent).toContain('模拟音色')
  expect(host.textContent).not.toContain('核实绑定')
  const detail = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '详情')!
  await act(async () => detail.click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('模拟只读')
})

it('labels historical sources separately and retains read-only configuration access', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  unmount = async () => { await act(async () => root.unmount()); host.remove() }
  request.mockImplementation(async (path: string) => path.startsWith('/app?') ? {data:{name:'历史配置'}} : {
    source_scope: { source: 'historical_snapshot', readonly: true, content_checked_at: '2026-09-14T11:21:10Z' },
    items: [{ name: '历史应用', ai_app_code: 'app_u_historical', accessible_sns: ['historical-sn'], configured_sns: ['historical-sn'] }] })
  await act(async () => root.render(<ModulePage module={modules.find(module => module.id === 'upstream')!}/>))
  expect(host.textContent).toContain('历史快照 · 只读')
  expect(host.textContent).not.toContain('模拟只读')
  expect(host.textContent).toContain('查看配置')
  expect(host.textContent).not.toContain('编辑草稿')
  expect(host.textContent).not.toContain('从上游拉取')
  expect(host.textContent).not.toContain('删除子应用')
  const detail = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '详情')!
  await act(async () => detail.click())
  const drawer = document.querySelector('[role="dialog"]')!
  expect(drawer.textContent).toContain('历史快照 · 只读')
  const close = Array.from(drawer.querySelectorAll('button')).find(button => button.textContent === '关闭')!
  await act(async () => close.click())
  const view = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '查看配置')!
  await act(async () => view.click())
  expect(document.body.textContent).toContain('历史配置')
  expect(document.body.textContent).not.toContain('编辑本地草稿')
})
it('tells the binding list is cut at the latest 100 only when the server reports more', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  unmount = async () => { await act(async () => root.unmount()); host.remove() }
  const items = [{ id: 'job-1', device_id: 'device', voice: '音色', status: 'pending_reconcile' }]
  request.mockResolvedValueOnce({ items, has_more: true })
  await act(async () => root.render(<ModulePage module={modules.find(module => module.id === 'bindings')!}/>))
  expect(host.textContent).toContain('仅显示最近 1 条待核对的绑定任务，更早的记录未列出。')
  request.mockResolvedValueOnce({ items, has_more: false })
  await act(async () => Array.from(host.querySelectorAll('button')).find(button => button.textContent === '刷新')!.click())
  expect(host.textContent).not.toContain('仅显示最近')
})
