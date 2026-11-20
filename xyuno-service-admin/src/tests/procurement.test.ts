import { expect, it } from 'vitest'
import { modules } from '@/app/modules'
import { procurementActions } from '@/features/procurement-actions'

it('routes account and cost management to the privileged technical API', () => {
  for (const id of ['procurement', 'supplier-costs']) {
    expect(modules.find(m => m.id === id)).toMatchObject({root:true,technical:true,path:'/'+id})
  }
})
it('uses the selected reporting day for bills and the account source for balances', () => {
  const row={id:'test',vendor:'deepseek',unit:'CNY',revision:3,threshold:'5'}
  const commands=procurementActions('supplier-costs',row,'2026-11-01')
  expect(commands[0].fields?.find(f=>f.key==='day')?.initial).toBe('2026-11-01')
  expect(commands.map(c=>c.path)).toEqual(['/procurement/test/bills','/procurement/test/bill-import','/procurement/test/sync'])
  expect(procurementActions('supplier-costs',{...row,vendor:'qwen'}).at(-1)?.path).toBe('/procurement/test/balance')
  expect(procurementActions('procurement',row)[0].payload({threshold:'8'},'op')).toEqual({revision:3,threshold:'8'})
})
