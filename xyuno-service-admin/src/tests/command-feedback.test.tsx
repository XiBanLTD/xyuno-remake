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
