import { act } from 'react'

// Browser layout and pointer APIs used by Radix are absent from JSDOM.
if (!globalThis.ResizeObserver) globalThis.ResizeObserver = class {
  observe() {} unobserve() {} disconnect() {}
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}

export async function chooseSelect(control: Element, value: string) {
  await act(async () => {
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find(option => option.dataset.value === value)
  if (!option) throw new Error('未找到选择项：' + value)
  await act(async () => { option.click() })
}

export function checked(control: Element) {
  return control.getAttribute('aria-checked') === 'true'
}
