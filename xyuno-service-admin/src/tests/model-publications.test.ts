import { describe, expect, it } from 'vitest'
import { modelPublicationCommands } from '../features/model-publications'
describe('Platform publication commands', () => {
 it('preserves catalog revision and encodes IDs', () => {
  const [publish, disable, emergency, rollback] = modelPublicationCommands({id:'a/b',revision:7})
  expect(publish.path).toBe('/model-catalog/a%2Fb/publications')
  expect(publish.payload({reason:'test'},'')).toEqual({revision:7,action:'publish',reason:'test'})
  expect(disable.successMessage).toContain('下架版本已保存')
  expect(disable.payload({reason:'test'},'').action).toBe('disable')
  expect(emergency.payload({reason:'test'},'').action).toBe('emergency_disable')
  expect(() => rollback.payload({target_version:0},'')).toThrow('正整数')
  expect(rollback.payload({target_version:2,reason:'test'},'')).toEqual({revision:7,target_version:2,reason:'test'})
 })
})
