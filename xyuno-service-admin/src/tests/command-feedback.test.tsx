import '../../../xyuno-business-admin/src/tests/ui-controls'
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AdminClient, ApiError } from '@/api/client'
import { CommandDialog, type Command } from '@/features/command-dialog'

let root: Root, host: HTMLDivElement
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
async function click(text: string) {
  const button = Array.from(document.querySelectorAll('button')).find(element => element.textContent === text)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}
async function open(command: Command) {
  const client = new AdminClient('/control-api', '')
  const request = vi.spyOn(client, 'request')
  const close = vi.fn()
  await act(async () => root.render(<CommandDialog client={client} command={command} onClose={close} onSaved={vi.fn()} />))
  return { request, close }
}
function expectFieldError(name: string, message: string) {
  const control = document.querySelector('[name="' + name + '"]')!
  expect(control.getAttribute('aria-invalid')).toBe('true')
  const description = document.getElementById(control.getAttribute('aria-describedby')!)
  expect(description?.textContent).toContain(message)
  return control
}

it('binds JSON errors to the field, then submits the corrected object', async () => {
  const { request } = await open({ title: '配置', path: '/config',
    fields: [{ key: 'config', kind: 'json', label: '配置内容', initial: [] }], payload: values => values })
  request.mockResolvedValue({ status: 'completed' })
  await click('确认提交')
  const control = expectFieldError('config', 'JSON 对象')
  expect(document.activeElement).toBe(control)
  expect(request).not.toHaveBeenCalled()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(control, '{"key":1}')
    control.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('确认提交')
  expect(request.mock.calls[0].slice(0, 2)).toEqual(['/config', { config: { key: 1 } }])
})

it('checks the audio source before upload and verifies an uncertain result without resubmitting', async () => {
  const { request, close } = await open({ title: '注册音色', path: '/voices', upload: true, proofPath: '/proof/',
    fields: [{ key: 'file', label: '本地音频', kind: 'file' }, { key: 'audio_file_url', label: '音频 URL', kind: 'url' }],
    payload: ({ audio_file_url }, operation_id) => ({ audio_file_url, operation_id }) })
  await click('确认提交')
  expectFieldError('audio_file_url', '二选一')
  const upload = document.querySelector<HTMLInputElement>('[name="file"]')!
  async function choose(name: string) {
    await act(async () => {
      Object.defineProperty(upload, 'files', { value: [new File(['abc'], name)], configurable: true })
      upload.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  await choose('sample.txt')
  await click('确认提交')
  expectFieldError('file', 'WAV')
  expect(request).not.toHaveBeenCalled()
  await choose('sample.wav')
  request.mockRejectedValueOnce(new ApiError('请求结果未知', 0, true))
  await click('确认提交')
  const operation = request.mock.calls[0][3]!.idempotency!
  expect(document.body.textContent).toContain('原操作编号 ' + operation)
  await click('取消')
  expect(close).not.toHaveBeenCalled()
  request.mockResolvedValueOnce({ status: 'completed' })
  await click('核实原操作')
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1].slice(0, 2)).toEqual(['/proof/' + operation, undefined])
  await click('完成')
  expect(close).toHaveBeenCalledOnce()
})

it('says the audit journal only covers the latest records when an uncertain operation is not found in a truncated list', async () => {
  const client = new AdminClient('/platform-api', '')
  const request = vi.spyOn(client, 'request')
  await act(async () => root.render(<CommandDialog client={client} onClose={vi.fn()} onSaved={vi.fn()}
    command={{ title: '保存', path: '/save', fields: [], payload: () => ({}) }} />))
  request.mockRejectedValueOnce(new ApiError('请求结果未知', 0, true))
  await click('确认提交')
  request.mockResolvedValueOnce({ items: [{ id: 'other', status: 'completed' }], has_more: true })
  await click('核实原操作')
  expect(request.mock.calls[1][0]).toBe('/audit')
  expect(document.body.textContent).toContain('审计列表只覆盖最近的 1 条记录，未找到该操作，请到审计记录页按日期查询。')
  request.mockResolvedValueOnce({ items: [{ id: 'other', status: 'completed' }], has_more: false })
  await click('核实原操作')
  expect(document.body.textContent).toContain('尚无已确认的操作结果，请稍后核实。')
})
it('resolves a provider creation path before stripping its routing ID from the HTTP body', async () => {
  const { providerCommand } = await import('@/features/model-catalog-page')
  const c = providerCommand()
  c.confirm = undefined
  c.fields = c.fields?.map(f => ({...f, initial: ({id:'p/new',display_name:'供应商',credential_ref:'vault/ref',enabled:false,reason:'登记'} as Record<string, unknown>)[f.key]}))
  const { request } = await open(c)
  request.mockResolvedValue({item:{id:'p/new',revision:1}})
  await click('确认提交')
  expect(request.mock.calls[0].slice(0,2)).toEqual(['/model-catalog/providers/p%2Fnew/changes', {revision:0,display_name:'供应商',credential_ref:'vault/ref',enabled:false,reason:'登记',affected_models:[]}])
})

it('requires refreshed revision after a provider conflict instead of resubmitting', async () => {
 const {providerCommand} = await import('@/features/model-catalog-page')
 const c=providerCommand({id:'p',display_name:'P',credential_ref:'ref',revision:2,enabled:false,affected_models:[]})
 c.confirm=undefined
 c.fields=c.fields?.map(f=>f.key==='reason'?{...f,initial:'启用'}:f)
 const {request}=await open(c)
 request.mockRejectedValue(new ApiError('revision_conflict',409))
 await click('确认提交')
 expect(document.body.textContent).toContain('请关闭并刷新')
 const submit=[...document.querySelectorAll('button')].find(b=>b.textContent==='确认提交')!
 expect(submit.disabled).toBe(true)
 await act(async()=>submit.click())
 expect(request).toHaveBeenCalledTimes(1)
})
