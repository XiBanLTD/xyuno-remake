// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Dialog, GuardedDialog } from '../components/shared/dialog'

let root: Root
let host: HTMLDivElement
let opener: HTMLButtonElement | undefined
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
  opener?.remove()
  opener = undefined
  vi.useRealTimers()
})
// Radix defers outside-pointer registration and unmount focus restoration.
async function flushTimers() {
  await act(async () => { await vi.runOnlyPendingTimersAsync() })
}
async function render(dirty: boolean, busy = false, onClose = vi.fn()) {
  await act(async () => root.render(
    <GuardedDialog title="测试编辑" dirty={dirty} busy={busy} onClose={onClose}>
      <input defaultValue="原值" />
    </GuardedDialog>,
  ))
  await flushTimers()
  return onClose
}
async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent === text)
  expect(button).toBeTruthy()
  await act(async () => button!.click())
  await flushTimers()
}
const closePaths = ['取消', '关闭弹窗', 'Escape', '遮罩'] as const
async function requestClose(path: typeof closePaths[number]) {
  if (path === 'Escape') {
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  } else if (path === '遮罩') {
    await act(async () => document.querySelector('[data-slot="dialog-overlay"]')!
      .dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true })))
  } else await click(path)
  await flushTimers()
}

describe('dialog closing rules', () => {
  it.each(closePaths)('closes untouched content through %s', async path => {
    const close = await render(false)
    await requestClose(path)
    expect(close).toHaveBeenCalledOnce()
  })
  it.each(closePaths)('guards dirty content through %s and retains editing until discard', async path => {
    const close = await render(true)
    await requestClose(path)
    expect(document.querySelector('[role="alertdialog"]')?.textContent)
      .toContain('有未保存的修改，关闭后将放弃这些修改。')
    expect(close).not.toHaveBeenCalled()
    await click('继续编辑')
    expect(close).not.toHaveBeenCalled()
    expect(document.querySelector('input')?.value).toBe('原值')
    await requestClose(path)
    await click('放弃修改')
    expect(close).toHaveBeenCalledOnce()
  })
  it('restored initial values close without confirmation', async () => {
    const close = await render(true)
    await render(false, false, close)
    await click('取消')
    expect(close).toHaveBeenCalledOnce()
    expect(document.body.textContent).not.toContain('有未保存的修改')
  })
  it.each(closePaths)('blocks %s while submission or an unknown result is pending', async path => {
    const close = await render(true, true)
    await requestClose(path)
    expect(close).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  })
})

it.each([undefined, 'title'] as const)('restores focus on each controlled opening with initial focus %s', async initialFocus => {
  opener = document.createElement('button')
  document.body.append(opener)
  opener.focus()
  const close = vi.fn()
  const renderControlled = async (open: boolean, dirty = false, busy = false) => {
    await act(async () => root.render(
      <Dialog open={open} onClose={close} themeClassName="resource-theme"
        title="资源详情" closeLabel="关闭" dirty={dirty} busy={busy} initialFocus={initialFocus}>
        <input defaultValue="原值" />
      </Dialog>,
    ))
    await flushTimers()
  }

  await renderControlled(true, true)
  expect(document.querySelector('[role="dialog"]')?.classList.contains('resource-theme')).toBe(true)
  expect(document.activeElement).toBe(document.querySelector(initialFocus ? '[data-slot="dialog-title"]' : 'input'))
  await click('关闭弹窗')
  expect(document.querySelector('[role="alertdialog"]')?.classList.contains('resource-theme')).toBe(true)
  await click('继续编辑')

  await renderControlled(true, false, true)
  expect(document.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')?.disabled).toBe(true)
  await renderControlled(true)
  await requestClose('遮罩')
  expect(close).toHaveBeenCalledOnce()
  await renderControlled(false)
  expect(document.activeElement).toBe(opener)

  await renderControlled(true, true)
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  await click('关闭')
  await click('放弃修改')
  expect(close).toHaveBeenCalledTimes(2)
  await renderControlled(false)
  expect(document.activeElement).toBe(opener)

  // A successful save closes from business state even while the form was dirty.
  await renderControlled(true, true)
  await renderControlled(false)
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(document.activeElement).toBe(opener)
})
