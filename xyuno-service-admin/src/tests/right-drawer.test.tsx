// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { RightDrawer } from '@/components/shared/right-drawer'

function Example({ busy = false }: { busy?: boolean }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('原值')
  return <>
    <button onClick={() => { setValue('原值'); setOpen(true) }}>查看记录</button>
    <RightDrawer open={open} onClose={() => setOpen(false)} title="编辑记录"
      dirty={value !== '原值'} busy={busy} themeClassName="test-theme"
      footer={<button onClick={() => setValue(value === '原值' ? '新值' : '原值')}>修改</button>}>
      <output>{value}</output>
    </RightDrawer>
  </>
}

let host: HTMLDivElement
let root: Root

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
  const button = [...document.querySelectorAll('button')].find(node => node.textContent === text)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}
async function escape() {
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
}
async function outside() {
  // Radix registers its document pointer listener after the opening pointer event.
  await new Promise(resolve => setTimeout(resolve, 5))
  await act(async () => document.querySelector('[data-slot="sheet-overlay"]')!
    .dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true })))
}
const drawer = () => document.querySelector('[role="dialog"]')
const confirmation = () => document.querySelector('[role="alertdialog"]')

it('guards all close paths, keeps draft when continuing, and discards only on confirmation', async () => {
  await act(async () => root.render(<Example />))
  await click('查看记录')
  await click('修改')
  for (const close of [outside, escape, () => click('关闭抽屉'), () => click('关闭')]) {
    await close()
    expect(confirmation()?.classList.contains('test-theme')).toBe(true)
    await click('继续编辑')
    expect(drawer()?.querySelector('output')?.textContent).toBe('新值')
  }
  await escape()
  await click('放弃修改')
  expect(drawer()).toBeNull()
  await click('查看记录')
  expect(drawer()?.querySelector('output')?.textContent).toBe('原值')
  await click('修改')
  await click('修改')
  await outside()
  expect(confirmation()).toBeNull()
  expect(drawer()).toBeNull()
})

it('holds the drawer open while busy and restores focus to its opener after closing', async () => {
  await act(async () => root.render(<Example busy />))
  const opener = host.querySelector('button')!
  opener.focus()
  await click('查看记录')
  await outside()
  await escape()
  await click('关闭抽屉')
  await click('关闭')
  expect(drawer()?.classList.contains('test-theme')).toBe(true)
  expect(confirmation()).toBeNull()
  await act(async () => root.render(<Example />))
  await escape()
  expect(drawer()).toBeNull()
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(document.activeElement).toBe(opener)
})
