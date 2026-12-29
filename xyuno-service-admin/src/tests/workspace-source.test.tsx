// @vitest-environment jsdom
import '../../../xyuno-business-admin/src/tests/ui-controls'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { Workspace } from '../features/workspace'
import { AdminClient } from '../api/client'
import { invalidateReadSnapshots } from '@xinyuzhou/admin-ui'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
const client = new AdminClient('/platform-api', 'workspace-fixture')
client.request = request
vi.mock('../api/session', () => ({ useSession: () => ({ platform: client,
  bootstrap: { principal: { role: 'superadmin' }, settings: {
    app_code: 'demo-app', device_code: 'demo-device', conversation_variable: 'demo-variable',
  } }, preview: false }) }))
vi.mock('@tanstack/react-router', () => ({ useSearch: () => ({}), useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))
vi.mock('../features/board-charts', () => ({ BoardCharts: () => null }))

it('shows the default application settings directly and identifies simulated benchmark values', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  request.mockImplementation(async (path: string) => {
    if (path === '/benchmark') return { available: true, successful: 116, requests: 120, elapsed_seconds: 24,
      source_scope: { source: 'SIMULATED' } }
    if (path.startsWith('/access?')) {
      // 工作台只要数量：每项按服务端分页读取一条取总数。
      const params = new URL(path, 'http://fixture').searchParams, enabled = params.get('disabled') === '0'
      const collection = params.get('collection')!
      if (params.get('ids')) return { [collection]: collection === 'applications' ? [{ id: 'pa001', name: '客服应用' }] : collection === 'devices' ? [{ id: 'dev9', name: '前台设备' }] : [], has_more: false, next_cursor: null, total: 1 }
      const total = { accounts: enabled ? 2 : 3, applications: enabled ? 4 : 5, devices: enabled ? 6 : 7 }[collection]!
      return { [collection]: [], has_more: total > 1, next_cursor: null, total }
    }
    if (path === '/licenses' || path === '/apps') return { items: [] }
    if (path.startsWith('/audit?') && path.includes('mode=summary')) return { from: '2026-01-01', to: '2026-01-02', as_of: new Date().toISOString(), total: 3, previous_total: null, statuses: [], previous_statuses: [], series: [],
      ranking: [{ target: 'pa001', count: 2 }, { target: 'dev9', count: 1 }] }
    return { items: [], statuses: [], series: [], ranking: [], total: 0, as_of: new Date().toISOString() }
  })
  try {
    await act(async () => root.render(<Workspace dashboard />))
    expect(host.textContent).toContain('对话压测报告样例')
    expect(host.textContent).toContain('模拟数据 · 非实测')
    expect(host.textContent).toContain('116 / 120')
    expect(host.textContent).not.toContain('最近一次对话压测')
    expect(host.textContent).not.toContain('历史测试记录')
    const settingsTitle = [...host.querySelectorAll('h2')].find(title => title.textContent === '默认应用配置')
    const settings = settingsTitle?.closest('[data-slot="card"]')
    expect(settings?.textContent).toContain('demo-app')
    expect(settings?.textContent).toContain('demo-device')
    expect(settings?.textContent).toContain('demo-variable')
    expect(settings?.querySelector('button, details, [hidden]')).toBeNull()
    // PG13：不再读取 /access 全量；指标来自带总数的分页读取，排行名称按编号批量读取。
    const paths = request.mock.calls.map(call => String(call[0]))
    expect(paths).not.toContain('/access')
    expect(host.textContent).toContain('启用账号 2 / 3')
    expect(host.textContent).toContain('启用应用 4 / 5')
    expect(host.textContent).toContain('启用设备 6 / 7')
    expect(paths).toContain('/access?collection=applications&limit=100&ids=pa001%2Cdev9')
    expect(paths).toContain('/access?collection=devices&limit=100&ids=pa001%2Cdev9')
  } finally {
    await act(async () => root.unmount()); host.remove(); invalidateReadSnapshots()
  }
})
