// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {Dialog, GuardedDialog} from '../components/shared/dialog'
let root:Root;let host:HTMLDivElement
beforeEach(()=>{(globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true;host=document.createElement('div');document.body.append(host);root=createRoot(host)})
afterEach(async()=>{await act(async()=>root.unmount());host.remove()})
async function render(dirty:boolean,busy=false,onClose=vi.fn()){await act(async()=>root.render(<GuardedDialog title="测试编辑" dirty={dirty} busy={busy} onClose={onClose}><input defaultValue="原值"/></GuardedDialog>));return onClose}
async function click(text:string){const button=[...document.querySelectorAll('button')].find(b=>b.textContent===text);expect(button).toBeTruthy();await act(async()=>button!.click())}
describe('dialog closing rules',()=>{
 it('closes an untouched dialog immediately',async()=>{const close=await render(false);await click('取消');expect(close).toHaveBeenCalledOnce()})
 it('keeps editing after dirty cancel, and only discards explicitly',async()=>{const close=await render(true);await click('取消');expect(document.body.textContent).toContain('有未保存的修改，关闭后将放弃这些修改。');expect(close).not.toHaveBeenCalled();await click('继续编辑');expect(close).not.toHaveBeenCalled();await click('取消');await click('放弃修改');expect(close).toHaveBeenCalledOnce()})
 it('restored initial values close without confirmation',async()=>{const close=await render(true);await render(false,false,close);await click('取消');expect(close).toHaveBeenCalledOnce();expect(document.body.textContent).not.toContain('有未保存的修改')})
 it('does not close while submission or unknown result is pending',async()=>{const close=await render(true,true);await click('取消');expect(close).not.toHaveBeenCalled();await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));expect(close).not.toHaveBeenCalled()})
})

it('applies the local theme to both layers and restores focus across controlled opens', async () => {
  const opener = document.createElement('button')
  document.body.append(opener)
  opener.focus()
  const close = vi.fn()
  const renderControlled = (open: boolean, dirty = false, busy = false) => act(async () => {
    root.render(<Dialog open={open} onClose={close} themeClassName="resource-theme"
      title="资源详情" closeLabel="关闭" dirty={dirty} busy={busy}><input defaultValue="原值" /></Dialog>)
  })

  await renderControlled(true, true)
  expect(document.querySelector('[role="dialog"]')?.classList.contains('resource-theme')).toBe(true)
  await click('关闭弹窗')
  expect(document.querySelector('[role="alertdialog"]')?.classList.contains('resource-theme')).toBe(true)
  await click('继续编辑')

  await renderControlled(true, false, true)
  expect(document.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')?.disabled).toBe(true)
  await renderControlled(true)
  await new Promise(resolve => setTimeout(resolve, 5))
  await act(async () => document.querySelector('[data-slot="dialog-overlay"]')!
    .dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true })))
  expect(close).toHaveBeenCalledOnce()

  await renderControlled(false)
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(document.activeElement).toBe(opener)
  await renderControlled(true)
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  await click('关闭')
  expect(close).toHaveBeenCalledTimes(2)
  opener.remove()
})
