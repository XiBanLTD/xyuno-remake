import '../../xyuno-business-admin/src/tests/ui-controls'
// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { useDemo, type DemoStore, type Work } from './demo'
import { Studio } from './works'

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

test('作品类型和状态筛选在分页前组合，空结果仍可修改筛选', async () => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
  const host=document.createElement('div')
  document.body.append(host)
  const root=createRoot(host)
  const works:Work[]=Array.from({length:12},(_,i)=>({id:String(i),owner:'me',revision:1,
    title:'作品'+i,body:'',summary:'',kind:i>9?'story':'character',state:i===11?'待审核':'草稿'}))
  function Harness() {
    const store=useDemo()
    return <Studio store={{...store,user:{id:'me',name:'作者',email:'',bio:'',avatar:'',personas:[],profileFacts:[],preferences:{theme:'system',allowProfile:true}},works}} go={()=>{}}/>
  }
  async function choose(field:string,text:string) {
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0))})
    await act(async()=>host.querySelector<HTMLButtonElement>(`button[aria-label^="筛选${field}，"]`)!.click())
    const option=[...document.querySelectorAll('label')].find(el=>el.textContent===text)!
    await act(async()=>option.querySelector<HTMLElement>('[role=checkbox]')!.click())
    await act(async()=>host.querySelector<HTMLButtonElement>(`button[aria-label^="筛选${field}，"][aria-expanded="true"]`)?.click())
  }
  try {
    await act(async()=>root.render(<Harness/>))
    expect(host.querySelectorAll('tbody tr')).toHaveLength(10)
    const picker=host.querySelector<HTMLSelectElement>('select[aria-label="选择页码"]')!
    await act(async()=>{picker.value='2';picker.dispatchEvent(new Event('change',{bubbles:true}))})
    expect(host.querySelector('tbody tr')?.textContent).toContain('作品10')
    await choose('类型','故事')
    expect(picker.value).toBe('1')
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2)
    await choose('状态','待审核')
    expect(host.querySelector('tbody')?.textContent).toContain('作品11')
    await choose('类型','角色')
    await choose('类型','故事')
    expect(host.textContent).toContain('尚无符合条件的作品')
    await choose('状态','草稿')
    expect(host.querySelectorAll('tbody tr')).toHaveLength(10)
  } finally { await act(async()=>root.unmount());host.remove() }
})
