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
    if (path === '/access') return { accounts: [{ id: 'admin-only', plan: null }], applications: [], devices: [] }
    if (path === '/licenses' || path === '/apps') return { items: [] }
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
  } finally {
    await act(async () => root.unmount()); host.remove(); invalidateReadSnapshots()
  }
})
