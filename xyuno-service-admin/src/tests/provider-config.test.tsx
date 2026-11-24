import '../../../xyuno-business-admin/src/tests/ui-controls'
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ModuleActions } from '@/features/module-actions'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/api/session', () => ({
  useSession: () => ({ control: { request }, bootstrap: { principal: { role: 'superadmin' } } }),
}))

let root: Root, host: HTMLDivElement
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  request.mockReset()
})
async function click(label: string) {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent === label)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}

it('keeps child app actions in place across sync and device states without offering them on parent apps', async () => {
  async function renderApp(code:string, sync_state:string, accessible_sns:string[]) {
    await act(async () => root.render(<ModuleActions id="upstream"
      row={{ai_app_code:code, sync_state, accessible_sns}} data={{items:[]}} onSaved={vi.fn()} />))
    return Object.fromEntries([...host.querySelectorAll('button')].map(button => [button.textContent, button.disabled]))
  }
  expect(await renderApp('app_u_child','failed',['sn-1'])).toMatchObject({'同步已保存草稿':false,'清除记忆':false,'删除子应用':false})
  const synced = await renderApp('app_u_child','synced',[])
  expect(synced).toMatchObject({'同步已保存草稿':true,'清除记忆':true,'删除子应用':true,'编辑草稿':true})
  await click('删除子应用')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(request).not.toHaveBeenCalled()
  const parent = await renderApp('app_t_parent','synced',['sn-1'])
  expect(parent).toHaveProperty('查看配置',false)
  expect(parent).not.toHaveProperty('删除子应用')
})

it('binds the selected provider ID and excludes connections already owned by any account', async () => {
  const current = { id: 'purchase-a', vendor: 'qwen', connections: ['owned-a'] }
  const accounts = { items: [current, { id: 'purchase-b', connections: ['owned-b'] }] }
  request.mockResolvedValueOnce({ items: ['owned-a','owned-b','free-id'].map(id => ({
    id, name: '同名连接', base_url: 'https://example.test/' + id,
  })) }).mockResolvedValueOnce({ status: 'completed' })
  await act(async () => root.render(<ModuleActions id="procurement" row={current} data={accounts} onSaved={vi.fn()}/>))
  await click('绑定供应商连接')
  const select = document.querySelector<HTMLSelectElement>('[data-slot=select-native]')!
  expect([...select.options].map(o => o.value)).toEqual(['', 'free-id'])
  expect(select.options[1].textContent).toContain('同名连接 · https://example.test/free-id')
  expect(select.validity.valueMissing).toBe(true)
  await act(async () => { select.value = 'free-id'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await click('确认提交')
  expect(request.mock.calls[1].slice(0, 2)).toEqual(['/procurement/purchase-a/connections', { provider_id: 'free-id' }])
})

it.each([
  ['接入 Qwen（阿里云百炼）','https://dashscope.aliyuncs.com/compatible-mode/v1'],
  ['接入 Kimi','https://api.moonshot.cn/v1'],
  ['接入 DeepSeek','https://api.deepseek.com/v1'],
])('opens %s with an editable official endpoint and empty credential', async (title, url) => {
  await act(async () => root.render(<ModuleActions id="providers" data={{ items: [] }} onSaved={vi.fn()}/>))
  await click(title)
  const address = document.querySelector<HTMLInputElement>('input[type="url"]')!
  expect(address.value).toBe(url)
  expect(address.readOnly).toBe(false)
  expect(document.querySelector<HTMLInputElement>('input[type="password"]')!.validity.valueMissing).toBe(true)
  expect(request).not.toHaveBeenCalled()
})
