import { SelectControl } from '@xinyuzhou/admin-ui'
import { useEffect, useRef, useState } from 'react'
import { readAccessPage, type AccessCollection, type AccessPage, type AccessQuery } from '@/api/access'
import type { AdminClient, RecordValue } from '@/api/client'
import { Input } from '@/components/ui/input'

/** 单次最多列出的选项数；更多时由搜索缩小范围，不会读取全部记录。 */
export const pickerPageSize = 50
export type PickerStatus = 'loading' | 'ready' | 'error'
type Props = {
  client: AdminClient | null
  collection: Extract<AccessCollection, 'accounts' | 'applications'>
  value: string
  onChange: (value: string) => void
  /** 服务端筛选条件，例如所属代理商、仅启用。 */
  filter?: Pick<AccessQuery, 'dealer_id' | 'disabled' | 'role'>
  /** 空值选项的文案；不传则没有空值选项。 */
  emptyLabel?: string
  noun: string
  disabled?: boolean
  /** 首次读取成功后为 ready；之后读取失败为 error，再次搜索不会回到 loading。 */
  onStatus?: (status: PickerStatus, message?: string) => void
  /** inline：直接输出搜索框和选择框，放入 FilterField；stacked：表单内上下排列并带状态说明。 */
  layout?: 'inline' | 'stacked'
}
const text = (value: unknown) => value === undefined || value === null ? '' : String(value)
const optionLabel = (row: RecordValue) => text(row.name) && text(row.name) !== text(row.id) ? text(row.name) + ' · ' + text(row.id) : text(row.id)

/** 按名称或编号在服务端搜索并选择一条记录；当前值不在搜索结果里时按 id 单独读取，不依赖完整列表。 */
export function AccessPicker({ client, collection, value, onChange, filter, emptyLabel, noun, disabled, onStatus, layout = 'stacked' }: Props) {
  const [typed, setTyped] = useState(''), [search, setSearch] = useState('')
  const [listed, setListed] = useState<AccessPage | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(false)
  const [current, setCurrent] = useState<{ id: string; row: RecordValue | null } | null>(null)
  const status = useRef(onStatus), ready = useRef(false)
  status.current = onStatus
  const filterKey = JSON.stringify(filter ?? {})
  useEffect(() => {
    const next = typed.trim()
    if (next === search) return
    const timer = setTimeout(() => setSearch(next), 300)
    return () => clearTimeout(timer)
  }, [typed, search])
  useEffect(() => {
    if (!client) return
    const abort = new AbortController()
    setLoading(true); setError('')
    if (!ready.current) status.current?.('loading')
    readAccessPage(client, collection, { limit: pickerPageSize, q: search || undefined, ...filter }, abort.signal).then(page => {
      if (abort.signal.aborted) return
      ready.current = true; setListed(page); setLoading(false); status.current?.('ready')
    }).catch(failure => {
      if (abort.signal.aborted) return
      const message = failure instanceof Error ? failure.message : '读取失败。'
      setError(message); setLoading(false); status.current?.('error', message)
    })
    return () => abort.abort()
  }, [client, collection, filterKey, search])
  const inList = !!value && !!listed?.rows.some(row => text(row.id) === value)
  useEffect(() => {
    if (!client || !value || inList) return
    const abort = new AbortController()
    readAccessPage(client, collection, { ids: [value], limit: 1 }, abort.signal)
      .then(page => { if (!abort.signal.aborted) setCurrent({ id: value, row: page.rows[0] ?? null }) })
      .catch(() => { if (!abort.signal.aborted) setCurrent({ id: value, row: null }) })
    return () => abort.abort()
  }, [client, collection, value, inList])
  const known = current?.id === value ? current : null
  const rows = listed?.rows ?? []
  const pinned = value && !inList ? [known?.row ?? null] : []
  const hint = error ? noun + '未能加载：' + error
    : loading && !listed ? '正在读取' + noun + '…'
    : listed && !listed.rows.length ? (search ? '没有符合搜索条件的' + noun + '。' : '没有可选的' + noun + '。')
    : listed?.hasMore ? `仅显示前 ${pickerPageSize} 项${listed.total === null ? '' : `（共 ${listed.total} 项）`}，输入名称或编号缩小范围。` : ''
  const search_ = <Input aria-label={'搜索' + noun} placeholder={'搜索' + noun + '…'} maxLength={80} value={typed} disabled={disabled}
    onChange={event => setTyped(event.target.value)} />
  const select = <SelectControl aria-label={noun} className={layout === 'inline' ? undefined : 'h-9 rounded-md border bg-background px-3'}
    value={value} disabled={disabled || (!listed && !error)} onValueChange={onChange}>
    {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
    {pinned.map(row => <option key={value} value={value}>{row ? optionLabel(row) : value + (known ? '（不在当前可见范围）' : '')}</option>)}
    {rows.map(row => <option key={text(row.id)} value={text(row.id)}>{optionLabel(row)}</option>)}
  </SelectControl>
  if (layout === 'inline') return <>{search_}{select}<span className="sr-only" role="status">{hint}</span></>
  return <div className="grid min-w-0 gap-1.5">
    {search_}{select}
    <span className="text-xs font-normal leading-relaxed text-muted-foreground empty:hidden" role={error ? 'alert' : 'status'}>{hint}</span>
  </div>
}
