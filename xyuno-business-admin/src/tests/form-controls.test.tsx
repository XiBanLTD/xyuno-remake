// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SelectControl } from '@xinyuzhou/admin-ui'
import { Input } from '@/components/ui/input'
import { chooseSelect } from './ui-controls'

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

test('shared select retains empty required validation, submitted values, disabled state and reopening baseline', async () => {
  function Form({ disabled = false }: { disabled?: boolean }) {
    const [value, setValue] = useState('')
    return <form><label htmlFor="channel">渠道</label><SelectControl id="channel" name="channel" required disabled={disabled}
      value={value} onValueChange={setValue}>
      <option value="">请选择渠道</option><option value="a">渠道 A</option><option value="b" disabled>渠道 B</option>
    </SelectControl><button type="button" onClick={() => setValue('')}>清空</button></form>
  }
  await act(async () => root.render(<Form />))
  const form = host.querySelector('form')!
  const native = () => host.querySelector<HTMLSelectElement>('[data-slot=select-native]')!
  const trigger = () => host.querySelector<HTMLButtonElement>('[role=combobox]')!
  expect(form.checkValidity()).toBe(false)
  expect(native().validity.valueMissing).toBe(true)
  await chooseSelect(trigger(), 'a')
  expect(form.checkValidity()).toBe(true)
  expect(new FormData(form).get('channel')).toBe('a')
  expect(trigger().textContent).toContain('渠道 A')
  await act(async () => host.querySelector<HTMLButtonElement>('button:last-child')!.click())
  expect(native().value).toBe('')
  expect(form.checkValidity()).toBe(false)
  await act(async () => root.render(null))
  await act(async () => root.render(<Form disabled />))
  expect(native().value).toBe('')
  expect(native().disabled).toBe(true)
  expect(trigger().disabled).toBe(true)
})

test('file selection uses the labelled Button, preserves native callbacks and clears file status on reset', async () => {
  const onChange = vi.fn()
  await act(async () => root.render(<form><label htmlFor="upload">音频文件</label>
    <Input id="upload" name="audio" type="file" accept=".wav" required onChange={onChange}/></form>))
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!
  const trigger = host.querySelector<HTMLButtonElement>('#upload')!
  expect(trigger.tagName).toBe('BUTTON')
  expect(trigger.labels?.[0]?.textContent).toBe('音频文件')
  expect(input.validity.valueMissing).toBe(true)
  const open = vi.spyOn(input, 'click')
  await act(async () => trigger.click())
  expect(open).toHaveBeenCalledOnce()
  const file = new File(['audio'], '音频.wav', { type: 'audio/wav' })
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
  expect(onChange).toHaveBeenCalledOnce()
  expect(host.querySelector('[role=status]')?.textContent).toBe('音频.wav')
  expect(trigger.textContent).toBe('重新选择文件')
  await act(async () => host.querySelector('form')!.reset())
  expect(host.querySelector('[role=status]')?.textContent).toBe('未选择文件')
  expect(host.textContent).not.toMatch(/Choose File|No file chosen/)
  input.focus()
  expect(document.activeElement).toBe(trigger)
})
