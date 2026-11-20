import {describe,expect,it} from 'vitest'
import {accessPayload,confirmedByRead} from '../features/access-dialog'
const fields={name:'应用',dealer_id:'dealer_a',app_id:'pa_a',instructions:'',timbre_code:'',voice_codes:'',prologue:'',llm_variable:'{}',profile_enabled:true,enable_search:false,disabled:false,expires_at:'',max_apps:'5',concurrency:'2',concurrency_max:'4',concurrency_editable:true}
describe('original access contracts',()=>{
 it('does not turn inherited absent APP settings into explicit overrides',()=>{
  expect(accessPayload('configure_application',{id:'pa_a',version:8,config:{}},fields,true)).toEqual({action:'configure_application',app_id:'pa_a',version:8,name:'应用',disabled:false,config:{}})
 })
 it('preserves explicit defaults and includes a newly edited setting',()=>{
  const body=accessPayload('configure_application',{id:'pa_a',version:8,config:{enable_search:false}}, {...fields,instructions:'new'},true)
  expect(body.config).toEqual({enable_search:false,instructions:'new'})
 })
 it('dealer plan updates cannot include root-only fields',()=>{
  expect(accessPayload('set_plan',{id:'dealer_a'},fields,false)).toEqual({action:'set_plan',dealer_id:'dealer_a',concurrency:2})
 })
 it('keeps device assignment version and zero expiry inheritance',()=>{
  expect(accessPayload('configure_device',{id:'dev_a',assignment_version:3},fields,false)).toEqual({action:'configure_device',device_id:'dev_a',assignment_version:3,app_id:'pa_a',name:'应用',disabled:false,overrides:{timbre_code:''},expires_at:0})
 })
 it('rejects non-object or duplicate prompt variables',()=>{
  expect(()=>accessPayload('create_application',{}, {...fields,llm_variable:'[]'},true)).toThrow('JSON 对象')
  expect(()=>accessPayload('create_application',{}, {...fields,llm_variable:'{"prompt":"duplicate"}'},true,'prompt')).toThrow('不要在变量中重复填写')
 })
 it('never treats a same-name record as proof of an unknown create or rotation',()=>{
  expect(confirmedByRead({action:'create_dealer',name:'应用'},{accounts:[{id:'dealer_a',name:'应用'}]})).toBe(false)
  expect(confirmedByRead({action:'rotate_login',dealer_id:'dealer_a'},{accounts:[{id:'dealer_a',keys:[{id:'new'}]}]})).toBe(false)
 })
 it('only verifies deletes using an explicitly returned resource list',()=>{
  expect(confirmedByRead({action:'delete_device_key',device_id:'dev_a'},{})).toBe(false)
  expect(confirmedByRead({action:'delete_device_key',device_id:'dev_a'},{devices:[]})).toBe(true)
 })
 it('requires device version advance and matching configuration to resolve uncertainty',()=>{
  const body=accessPayload('configure_device',{id:'dev_a',assignment_version:3},fields,false)
  const current={...body,id:'dev_a',disabled:0}
  expect(confirmedByRead(body,{devices:[current]})).toBe(false)
  expect(confirmedByRead(body,{devices:[{...current,assignment_version:4}]})).toBe(true)
 })
})
