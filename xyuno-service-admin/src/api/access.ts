import type { AdminClient, RecordValue } from './client'

/** 服务端 `GET /api/access` 的分页读取（PG13）：只返回一个集合，按 id 升序，游标为上一页最后一条的 id。 */
export type AccessCollection = 'accounts' | 'applications' | 'devices'
export type AccessQuery = {
  limit?: number
  cursor?: string | null
  q?: string
  disabled?: string
  role?: string
  dealer_id?: string
  app_id?: string
  ids?: string[]
}
export type AccessPage = { rows: RecordValue[]; hasMore: boolean; nextCursor: string | null; total: number | null }

/** 服务端单次最多 100 个 id。 */
export const accessIdsLimit = 100

export function accessPath(collection: AccessCollection, query: AccessQuery = {}) {
  const params = new URLSearchParams({ collection })
  if (query.limit) params.set('limit', String(query.limit))
  if (query.cursor) params.set('cursor', query.cursor)
  for (const key of ['q', 'disabled', 'role', 'dealer_id', 'app_id'] as const) if (query[key]) params.set(key, query[key]!)
  if (query.ids?.length) params.set('ids', query.ids.join(','))
  return '/access?' + params
}

export function accessPageOf(collection: AccessCollection, reply: RecordValue): AccessPage {
  const rows = reply[collection]
  if (!Array.isArray(rows)) throw new Error('管理服务返回的列表格式不正确。')
  return {
    rows: rows.filter((row): row is RecordValue => !!row && typeof row === 'object'),
    hasMore: reply.has_more === true,
    nextCursor: typeof reply.next_cursor === 'string' ? reply.next_cursor : null,
    total: typeof reply.total === 'number' ? reply.total : null,
  }
}

export async function readAccessPage(client: AdminClient, collection: AccessCollection, query: AccessQuery = {}, signal?: AbortSignal) {
  return accessPageOf(collection, await client.request(accessPath(collection, query), undefined, signal))
}
