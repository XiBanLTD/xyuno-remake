// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { useDemo, type DemoStore, type Work } from './demo'

test('demo accounts isolate private work, preserve submitted snapshots, and restore drafts and bookmarks', async () => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
  let store!:DemoStore
  function Harness(){store=useDemo();return null}
  const root=createRoot(document.createElement('div'))
  await act(()=>root.render(<Harness/>))
  await act(()=>store.register('writer@example.com','Friendly123','作者'))
  const content={title:'渡口',kind:'story' as const,body:'船从水面划过。',summary:'渡口的故事'}
  await act(()=>store.save(content))
  const draft=store.works[0]
  await act(()=>store.changeReview(draft))
  expect(store.works[0].submission).toMatchObject(content)
  expect(()=>store.save({...content,title:'逾期覆盖'},draft)).toThrow()
  const submitted=store.works[0]
  await act(()=>store.favorite('demo-train'))
  await act(()=>store.logout())
  await act(()=>store.register('reader@example.com','Visitor123','读者'))
  expect(store.works).toHaveLength(0)
  expect(store.favorites).toEqual([])
  expect(()=>store.changeReview(submitted)).toThrow()
  await act(()=>store.logout())
  await act(()=>store.login('writer@example.com','Friendly123'))
  expect(store.favorites).toEqual(['demo-train'])
  await act(()=>store.changeReview(store.works[0]))
  expect(store.works[0].state).toBe('草稿')
  expect(store.works[0].submission).toBeUndefined()
  const saved=JSON.parse(localStorage.getItem('xyuno-client:react-demo:v1')!)
  expect(saved.works.some((w:Work)=>w.id===draft.id)).toBe(true)
  expect(JSON.stringify(saved)).not.toContain('Friendly123')
  await act(()=>store.remove(store.works[0]))
  expect(store.works).toHaveLength(0)
  await act(()=>root.unmount())
})
