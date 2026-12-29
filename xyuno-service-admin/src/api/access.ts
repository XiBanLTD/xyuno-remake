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

export type AccessCounts = { dealers: number; dealersEnabled: number; applications: number; applicationsEnabled: number; devices: number; devicesEnabled: number }
/** 工作台指标：每项一次 `limit=1` 的分页读取，只取服务端对同一条件的总数，不读取记录本身。 */
export async function readAccessCounts(client: AdminClient, signal?: AbortSignal): Promise<AccessCounts> {
  const total = async (collection: AccessCollection, query: AccessQuery) => {
    const { total } = await readAccessPage(client, collection, { limit: 1, ...query }, signal)
    if (total === null) throw new Error('管理服务没有返回总数。')
    return total
  }
  const [dealers, dealersEnabled, applications, applicationsEnabled, devices, devicesEnabled] = await Promise.all([
    total('accounts', { role: 'dealer' }), total('accounts', { role: 'dealer', disabled: '0' }),
    total('applications', {}), total('applications', { disabled: '0' }),
    total('devices', {}), total('devices', { disabled: '0' }),
  ])
  return { dealers, dealersEnabled, applications, applicationsEnabled, devices, devicesEnabled }
}

/** 一次最多为排行里的这么多个对象查名称，其余显示原编号。 */
export const nameLookupLimit = 500
/** 按编号批量读取应用与设备的名称；编号既可能是应用也可能是设备，两个集合各查一次。 */
export async function readAccessNames(client: AdminClient, targets: string[], signal?: AbortSignal) {
  const names = new Map<string, string>()
  const wanted = [...new Set(targets.filter(Boolean))].slice(0, nameLookupLimit)
  for (let start = 0; start < wanted.length; start += accessIdsLimit) {
    const ids = wanted.slice(start, start + accessIdsLimit)
    for (const collection of ['applications', 'devices'] as const)
      for (const row of (await readAccessPage(client, collection, { ids, limit: accessIdsLimit }, signal)).rows)
        names.set(String(row.id), String(row.name || row.id))
  }
  return names
}
