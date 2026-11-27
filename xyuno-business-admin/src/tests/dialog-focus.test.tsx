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
