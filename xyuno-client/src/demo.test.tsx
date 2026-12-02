// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { useDemo } from './demo'
test('未接入服务不提供伪造用户、内容或本地成功操作', async () => {
 const store = useDemo()
 expect(store.user).toBeNull()
 expect(store.publications).toEqual([])
 expect(store.works).toEqual([])
 await expect(store.login('demo@example.com', 'password')).rejects.toThrow('尚未接入')
 expect(() => store.save({title:'标题',summary:'摘要',body:'正文',kind:'story'})).toThrow('尚未接入')
})
