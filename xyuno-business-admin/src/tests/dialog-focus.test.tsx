// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GuardedDialog } from '@/components/shared/dialog'

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  await flushTimers()
  host.remove()
  vi.useRealTimers()
})
async function flushTimers() {
  await act(async () => { await vi.runOnlyPendingTimersAsync() })
}
async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent === text)
  expect(button).toBeTruthy()
  // Focus models a keyboard activation; jsdom's button.click() does not focus.
  await act(async () => { button!.focus(); button!.click() })
  await flushTimers()
}
function Harness({ initialFocus }: { initialFocus?: 'title' }) {
  const [open, setOpen] = useState(false)
  return <>
    <button onClick={() => setOpen(true)}>打开</button>
    {open && <GuardedDialog title="编辑测试" initialFocus={initialFocus} dirty onClose={() => setOpen(false)}
      footer={<button onClick={() => setOpen(false)}>保存成功</button>}>
      <input defaultValue="修改值" />
    </GuardedDialog>}
  </>
}
it.each([undefined, 'title'] as const)('restores the opener after discard and successful save with initial focus %s', async initialFocus => {
  await act(async () => root.render(<Harness initialFocus={initialFocus} />))
  await click('打开')
  const opener = host.querySelector('button')
  expect(document.activeElement).toBe(document.querySelector(initialFocus ? '[data-slot="dialog-title"]' : 'input'))
  await click('取消')
  await click('继续编辑')
  expect(document.querySelector('input')?.value).toBe('修改值')
  await click('取消')
  await click('放弃修改')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(opener)

  await click('打开')
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  await click('保存成功')
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

const closePaths = ['Escape', '关闭', '遮罩', '取消'] as const
async function requestVia(path: typeof closePaths[number]) {
  if (path === 'Escape') {
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  } else if (path === '遮罩') {
    await act(async () => {
      const event = new MouseEvent('pointerdown', { bubbles: true, button: 0 })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      document.querySelector('[data-slot="dialog-overlay"]')!.dispatchEvent(event)
    })
  } else await click(path)
  await flushTimers()
}
function ClosePathsHarness({ busy = false }: { busy?: boolean }) {
  const [open, setOpen] = useState(true)
  const [value, setValue] = useState('初值')
  return <>
    <button onClick={() => { setValue('初值'); setOpen(true) }}>重新打开</button>
    {open && <GuardedDialog title="关闭路径" busy={busy} dirty={value !== '初值'} onClose={() => setOpen(false)}>
      <input value={value} readOnly />
      <button onClick={() => setValue('修改值')}>修改</button>
      <button onClick={() => setValue('初值')}>还原</button>
    </GuardedDialog>}
  </>
}
it.each(closePaths)('%s shares dirty confirmation, restores baseline and closes unchanged drafts', async path => {
  await act(async () => root.render(<ClosePathsHarness />))
  await flushTimers()
  await click('修改')
  await requestVia(path)
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
  await click('继续编辑')
  expect(document.querySelector('input')?.value).toBe('修改值')
  await requestVia(path)
  await click('放弃修改')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await click('重新打开')
  expect(document.querySelector('input')?.value).toBe('初值')
  await click('修改')
  await click('还原')
  await requestVia(path)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
})
it.each(closePaths)('%s cannot bypass the submitting or uncertain-result busy lock', async path => {
  await act(async () => root.render(<ClosePathsHarness busy />))
  await flushTimers()
  await click('修改')
  await requestVia(path)
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  await act(async () => root.render(<ClosePathsHarness />))
  await requestVia(path)
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
})
