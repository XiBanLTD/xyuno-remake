import {afterEach,describe,expect,it,vi} from 'vitest'
import {AdminClient,redact} from '../api/client'
afterEach(()=>vi.unstubAllGlobals())
describe('management HTTP boundary',()=>{
 it('uses same-origin platform path and in-memory bearer; does not retry writes',async()=>{
  const fetch=vi.fn().mockRejectedValue(new TypeError('network'));vi.stubGlobal('fetch',fetch)
  await expect(new AdminClient('/platform-api','test').request('/access',{action:'create_dealer',name:'A'})).rejects.toMatchObject({uncertain:true})
  expect(fetch).toHaveBeenCalledTimes(1);expect(fetch.mock.calls[0][0]).toBe('/platform-api/access')
 })
 it('preserves unknown outcome for a DELETE without a body',async()=>{
  const fetch=vi.fn().mockRejectedValue(new TypeError('network'));vi.stubGlobal('fetch',fetch)
  await expect(new AdminClient('/control-api','test').request('/providers/one',undefined,undefined,{method:'DELETE'})).rejects.toMatchObject({uncertain:true})
  expect(fetch).toHaveBeenCalledTimes(1)
 })
 it('only treats explicit not-migrated 503 as known rejected write',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error:{message:'此管理接口尚未迁移，请继续使用原管理服务。'}}),{status:503})))
  await expect(new AdminClient('/platform-api','test').request('/access',{})).rejects.toMatchObject({uncertain:false,status:503})
 })
 it('preserves unknown outcome on other server failures',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error:{message:'unavailable'}}),{status:503})))
  await expect(new AdminClient('/platform-api','test').request('/access',{})).rejects.toMatchObject({uncertain:true})
 })
 it('clears platform session on revoked credentials',async()=>{
  const logout=vi.fn();vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('{}',{status:401})))
  await expect(new AdminClient('/platform-api','test',logout).request('/access')).rejects.toMatchObject({status:401});expect(logout).toHaveBeenCalledOnce()
 })
 it('redacts nested credentials from general details',()=>{expect(redact({name:'ok',items:[{api_key:'secret',issued_login:'login',license_key:'license'}]})).toEqual({name:'ok',items:[{api_key:'••••••••',issued_login:'••••••••',license_key:'••••••••'}]})})
})

it('unwraps the business policy envelope while preserving raw platform detail data',async()=>{
 const data={items:[{capability_id:'conversation.turn'}]}
 vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(new Response(JSON.stringify({code:'ok',message:'成功',data})))))
 expect(await new AdminClient('/control-api','test').request('/capabilities')).toEqual(data)
 expect(await new AdminClient('/platform-api','test').request('/app')).toMatchObject({data})
})
