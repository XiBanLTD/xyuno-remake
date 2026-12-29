import { chooseSelect } from '../../../xyuno-business-admin/src/tests/ui-controls'
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, AdminClient } from '@/api/client'
import { accessPath } from '@/api/access'
import { invalidateReadSnapshots } from '@xinyuzhou/admin-ui'
import { ModulePage } from '@/features/module-page'
import { AccessDialog, verificationTarget } from '@/features/access-dialog'
import { modules } from '@/app/modules'

const { error } = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error, warning: vi.fn() } }))
vi.mock('@tanstack/react-router', async importOriginal => ({ ...await importOriginal<typeof import('@tanstack/react-router')>(), Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))
const client = new AdminClient('/platform-api', 'fixture')
const request = vi.fn()
client.request = request as never
vi.mock('@/api/session', () => ({
  useSession: () => ({ platform: client, control: client, bootstrap: { principal: { id: 'root', role: 'superadmin' } } }),
}))

type Row = { id: string; name: string; dealer_id: string; disabled: number; version: number; device_count: number; config: object; routes: [] }
const apps: Row[] = Array.from({ length: 25 }, (_, i) => ({ id: 'pa' + String(i + 1).padStart(3, '0'), name: '应用' + (i + 1), dealer_id: 'dealer' + (i % 2), disabled: i % 5 === 0 ? 1 : 0, version: 1, device_count: 0, config: {}, routes: [] }))
function serve(path: string) {
  const url = new URL(path, 'http://fixture'), params = url.searchParams, collection = params.get('collection')
  if (url.pathname !== '/access' || collection !== 'applications') throw new Error('unexpected ' + path)
  const q = (params.get('q') ?? '').toLowerCase(), cursor = params.get('cursor'), limit = Number(params.get('limit') ?? 50)
  const ids = params.get('ids')?.split(',')
  const matched = apps.filter(app => (!q || app.name.toLowerCase().includes(q) || app.id.includes(q)) && (!params.get('disabled') || String(app.disabled) === params.get('disabled')) && (!ids || ids.includes(app.id)))
  const after = cursor ? matched.filter(app => app.id > cursor) : matched
  const rows = after.slice(0, limit)
  const more = after.length > limit
  return { applications: rows, has_more: more, next_cursor: more ? rows.at(-1)!.id : null, total: matched.length }
}
let root: Root, host: HTMLDivElement
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  invalidateReadSnapshots(); request.mockReset(); error.mockReset()
  request.mockImplementation(async (path: string) => serve(path))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); history.replaceState(null, '', '/') })
const module = (id: string) => modules.find(m => m.id === id)!
const pagePaths = () => request.mock.calls.map(call => String(call[0])).filter(path => path.startsWith('/access?') && !path.includes('limit=50'))
const lastPage = () => pagePaths().at(-1)!
const ids = () => Array.from(host.querySelectorAll('tbody tr'), row => row.children[2]?.textContent)
const setValue = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true }))
})
const pageLabel = () => host.querySelector('[aria-label="选择页码"]')?.textContent
const button = (text: string) => Array.from(host.querySelectorAll('button')).find(element => element.textContent === text)!

describe('代理商应用页服务端分页', () => {
  it('每页取默认条数，下一页带游标，搜索回到第一页并按服务端条件重新计数', async () => {
    await act(async () => root.render(<ModulePage module={module('applications')} />))
    expect(lastPage()).toBe(accessPath('applications', { limit: 10 }))
    expect(host.textContent).toContain('查询共 25 条')
    expect(ids()).toHaveLength(10)
    expect(pageLabel()).toBe('第 1 / 3 页')

    await act(async () => button('下一页').click())
    expect(lastPage()).toBe(accessPath('applications', { limit: 10, cursor: 'pa010' }))
    expect(ids()).toHaveLength(10)
    expect(pageLabel()).toBe('第 2 / 3 页')
    await act(async () => button('下一页').click())
    expect(lastPage()).toContain('cursor=pa020')
    expect(ids()).toHaveLength(5)
    expect((button('下一页') as HTMLButtonElement).disabled).toBe(true)

    // 搜索不是过滤当前页：请求带 q，不带游标，页码回到 1，总数是服务端对同一条件的计数。
    await setValue(host.querySelector<HTMLInputElement>('input[aria-label="搜索记录"]')!, '应用2')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
    expect(lastPage()).toBe(accessPath('applications', { limit: 10, q: '应用2' }))
    expect(pageLabel()).toBe('第 1 / 1 页')
    expect(host.textContent).toContain('查询共 7 条')
    expect(host.textContent).toContain('共 7 条匹配 · 本页 7 条')
    expect(host.textContent).not.toContain('已加载')
  })

  it('每页条数改变回到第一页并丢弃游标，页码选择只列出已取得游标的页', async () => {
    await act(async () => root.render(<ModulePage module={module('applications')} />))
    // 只取得第 2 页的游标：页码选择提示只有已访问的页和下一页可选，而不是总页数。
    expect(host.querySelector('[title="可选择已访问的页码，以及已取得游标的下一页。"]')).not.toBeNull()
    await act(async () => button('下一页').click())
    expect(pageLabel()).toBe('第 2 / 3 页')
    const size = Array.from(host.querySelectorAll('label')).find(label => label.textContent?.startsWith('每页条数'))!.querySelector('button')!
    await chooseSelect(size, '20')
    expect(lastPage()).toBe(accessPath('applications', { limit: 20 }))
    expect(pageLabel()).toBe('第 1 / 2 页')
    expect(ids()).toHaveLength(20)
  })

  it('已停用的列筛选在服务端执行，并回到第一页', async () => {
    await act(async () => root.render(<ModulePage module={module('applications')} />))
    await act(async () => button('下一页').click())
    expect(lastPage()).toContain('cursor=pa010')
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label^="筛选已停用"]')!
    await act(async () => trigger.click())
    const yes = Array.from(document.querySelectorAll('label')).find(label => label.textContent === '是')!.querySelector('button')!
    await act(async () => yes.click())
    expect(lastPage()).toBe(accessPath('applications', { limit: 10, disabled: '1' }))
    expect(host.textContent).toContain('查询共 5 条')
    expect(pageLabel()).toBe('第 1 / 1 页')
  })

  it('末页记录被删光后刷新回退到仍有记录的页', async () => {
    await act(async () => root.render(<ModulePage module={module('applications')} />))
    await act(async () => button('下一页').click())
    await act(async () => button('下一页').click())
    expect(pageLabel()).toBe('第 3 / 3 页')
    const removed = apps.splice(20)
    try {
      await act(async () => button('刷新').click())
      expect(pageLabel()).toBe('第 2 / 2 页')
      expect(ids()).toHaveLength(10)
      expect(host.textContent).toContain('查询共 20 条')
    } finally { apps.push(...removed) }
  })

  it('无匹配时显示无匹配而不是暂无记录', async () => {
    await act(async () => root.render(<ModulePage module={module('applications')} />))
    await setValue(host.querySelector<HTMLInputElement>('input[aria-label="搜索记录"]')!, '不存在的应用')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
    expect(host.textContent).toContain('没有符合条件的记录')
    expect(host.textContent).toContain('查询共 0 条')
  })

  it('读取失败保留错误提示，不显示为空列表', async () => {
    request.mockRejectedValue(new ApiError('管理服务不可用', 503))
    await act(async () => root.render(<ModulePage module={module('applications')} />))
    expect(error).toHaveBeenCalled()
    expect(host.textContent).not.toContain('暂无记录')
    expect(host.textContent).not.toContain('没有符合条件的记录')
  })
})

describe('SK 页按应用筛选', () => {
  it('从下属 SK 链接进入时按 app_id 筛选，应用名按 id 单独读取', async () => {
    history.replaceState(null, '', '/?app=pa900')
    request.mockImplementation(async (path: string) => {
      const params = new URL(path, 'http://fixture').searchParams
      if (params.get('collection') === 'devices') return { devices: [{ id: 'dev1', name: '设备1', app_id: 'pa900', assignment_version: 1, disabled: 0 }], has_more: false, next_cursor: null, total: 1 }
      return serve(path)
    })
    await act(async () => root.render(<ModulePage module={module('devices')} />))
    expect(lastPage()).toBe(accessPath('devices', { limit: 10, app_id: 'pa900' }))
    expect(request.mock.calls.map(call => String(call[0]))).toContain(accessPath('applications', { ids: ['pa900'], limit: 1 }))
    expect(host.textContent).toContain('查询共 1 条')
    expect(host.textContent).toContain('pa900（不在当前可见范围）')
  })
})

describe('写入结果未知时按 id 核实', () => {
  it('只读取被写入的那条记录，不读全量', async () => {
    const reads: string[] = []
    request.mockImplementation(async (path: string, body?: unknown) => {
      if (body) throw new ApiError('网络中断', 0, true)
      reads.push(path)
      const params = new URL(path, 'http://fixture').searchParams
      if (params.get('collection') === 'devices') return { devices: [], has_more: false, next_cursor: null, total: 0 }
      return serve(path)
    })
    const onSaved = vi.fn()
    await act(async () => root.render(<AccessDialog action="delete_device_key" row={{ id: 'dev1', name: '设备1' }} onClose={vi.fn()} onSaved={onSaved} />))
    await act(async () => Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === '确认删除')!.click())
    expect(document.body.textContent).toContain('请求结果未知')
    await act(async () => Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === '读取最新记录核实')!.click())
    expect(reads).toEqual([accessPath('devices', { ids: ['dev1'], limit: 1 })])
    expect(reads.some(path => path === '/access')).toBe(false)
    expect(document.body.textContent).toContain('最新记录已符合所提交的配置或删除状态')
    expect(onSaved).toHaveBeenCalled()
  })

  it('核实目标：只有已知 id 的写入可核实，创建与轮换口令没有', () => {
    expect(verificationTarget({ action: 'set_plan', dealer_id: 'd1' })).toEqual({ collection: 'accounts', id: 'd1' })
    expect(verificationTarget({ action: 'disable_dealer', dealer_id: 'd1' })).toEqual({ collection: 'accounts', id: 'd1' })
    expect(verificationTarget({ action: 'configure_application', app_id: 'a1' })).toEqual({ collection: 'applications', id: 'a1' })
    expect(verificationTarget({ action: 'delete_application', app_id: 'a1' })).toEqual({ collection: 'applications', id: 'a1' })
    expect(verificationTarget({ action: 'configure_device', device_id: 'v1' })).toEqual({ collection: 'devices', id: 'v1' })
    expect(verificationTarget({ action: 'delete_device_key', device_id: 'v1' })).toEqual({ collection: 'devices', id: 'v1' })
    for (const action of ['create_dealer', 'rotate_login', 'create_application', 'create_device', 'reveal_device_key']) expect(verificationTarget({ action, dealer_id: 'd1', app_id: 'a1', device_id: 'v1' })).toBeNull()
  })
})

describe('对话框里的 APP 选择', () => {
  it('只读取一页并按搜索词在服务端查找，不读取全部 APP', async () => {
    await act(async () => root.render(<AccessDialog action="create_device" row={{}} onClose={vi.fn()} onSaved={vi.fn()} />))
    const paths = () => request.mock.calls.map(call => String(call[0]))
    expect(paths()).toEqual([accessPath('applications', { limit: 50, disabled: '0' })])
    const submit = () => Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === '确认提交') as HTMLButtonElement
    expect(submit().disabled).toBe(false)
    await setSearch('应用2')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
    expect(paths().at(-1)).toBe(accessPath('applications', { limit: 50, q: '应用2', disabled: '0' }))
    expect(paths().some(path => path === '/access')).toBe(false)
  })

  it('选项读取失败时不能提交，并显示原因', async () => {
    request.mockRejectedValue(new ApiError('管理服务不可用', 503))
    await act(async () => root.render(<AccessDialog action="create_device" row={{}} onClose={vi.fn()} onSaved={vi.fn()} />))
    const submit = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === '确认提交') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    expect(document.body.textContent).toContain('可选账号 / APP 未能加载')
  })
})
async function setSearch(value: string) {
  const input = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索APP"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
