import { operationPage } from './operation-sort'
import { object, rows, str, type Row } from '../live/api'
import { DemoFailure, page, type DemoContext, type DemoDb } from './state'
export { validateDemoToken } from './admin-identity'

const now = () => new Date().toISOString()
function reject(message: string, status = 400): never { throw new DemoFailure(message, status) }
export function customers(db: DemoDb) {
	const list = db.tables.accounts ??= ['林间来信', '山野', '纸上星球', '静海'].map((name, index) => ({
		id: 'demo-account-' + (index + 1), tenant_id: 'demo', email: `reader${index + 1}@example.test`, phone: '',
		display: { name, bio: '', avatar: '' }, revision: 1, is_beta: index !== 3, product_status: index === 3 ? 'suspended' : 'active',
		xiaohongshu_id: index === 1 ? 'demoreader' : '', registration_source: index === 1 ? 'xiaohongshu' : 'invitation', created_at: '2026-11-16T08:00:00Z',
		online_ms: (index + 1) * 62000, last_active_at: '2026-11-20T02:00:00Z', days: [{ day: '2026-11-20', active_ms: (index + 1) * 62000 }], actions: []
	}))
  // The original demo wallet already belongs to the first seeded customer.
  const original = list.find(row => row.id === 'demo-account-1');
  if (original) original.upstream_user_id ??= 'demo-device-demo-account-1';
  return list;
}
// Local preview only. The DEMO value cannot authenticate against a gateway.
export function demoCustomerSk(ctx: DemoContext): Row {
	const { db, segments, body, method, operationKey } = ctx;
	const account = customers(db).find(item => item.id === segments[1]);
	if (!account) return reject('客户账号不存在。', 404);
	const issued = db.tables['demo-sk-bindings'] ??= [];
	const previous = issued.filter(item => item.account_id === account.id).at(-1);
	const application = { id: 'demo-app-' + account.tenant_id, name: '演示应用' };
	if (method === 'GET') return {
		account_id: account.id, tenant_id: account.tenant_id, state: previous ? 'bound' : 'unbound',
		key_id: previous?.key_id ?? null, app_id: previous?.app_id ?? null, applications: [application], pending: null,
		can_issue: !previous && account.product_status === 'active', can_reset: !!previous && account.product_status === 'active',
		reason: account.product_status === 'active' ? '' : '此账号当前不可下发或重置 SK。'
	};
	if (method !== 'POST' || !operationKey || !['issue', 'reset'].includes(str(body.action))) return reject('无效的签发操作。');
	if (account.product_status !== 'active') return reject('此账号当前不可管理 SK。', 403);
	const existing = issued.find(item => item.operation_id === operationKey);
	if (existing && (existing !== previous || existing.action !== body.action || existing.account_id !== account.id ||
		(body.action === 'issue' && existing.app_id !== body.app_id)))
		throw new DemoFailure('该请求已失效，请重新查看账号绑定。', 409, 'sk_operation_superseded');
	if (!existing && ((body.action === 'issue' && (previous || body.app_id !== application.id)) || (body.action === 'reset' && !previous)))
		return reject('账号绑定状态已改变。', 409);
	const record = existing ?? {
		account_id: account.id, tenant_id: account.tenant_id, app_id: application.id,
		device_id: account.upstream_user_id || 'demo-device-' + account.id, key_id: crypto.randomUUID(), operation_id: operationKey, action: body.action
	};
	if (!existing) {
		issued.push(record);
		account.upstream_user_id = record.device_id;
		action(account, body.action === 'issue' ? 'account_sk_issue' : 'account_sk_reset');
	}
	return {
		account_id: record.account_id, tenant_id: record.tenant_id, app_id: record.app_id, device_id: record.device_id,
		key_id: record.key_id, issued_sk: 'DEMO-ONLY-' + record.key_id
	};
}
function action(account: Row, kind: string, reason = '') {
	account.actions = [{ action: kind, actor_id: 'root', created_at: now(), details: { reason } }, ...rows(account.actions)]
}
function accountResource({ db, segments, method, body, query }: DemoContext): Row | undefined {
	const [, id, resource] = segments
	if (resource) return undefined
	const accounts = customers(db)
	const q = (query.get('q') || '').toLowerCase()
	const filtered = accounts.filter(row => row.product_status !== 'deleted' && (!q || [row.id, row.email, row.phone, row.xiaohongshu_id, object(row.display).name].some(v => str(v).toLowerCase().includes(q)))
		&& (!query.get('tenant_id') || row.tenant_id === query.get('tenant_id')) && (!query.get('beta') || query.get('beta')!.split(',').includes(String(row.is_beta)))
		&& (!query.get('status') || query.get('status')!.split(',').includes(str(row.product_status))) && (!query.get('sources') || query.get('sources')!.split(',').includes(str(row.registration_source) || 'unknown')) && (query.get('missing') !== 'true' || !row.xiaohongshu_id))
	if (!id && method === 'GET') {
		const bytesByAccount = new Map<Row, bigint>(filtered.map(account => [account, 0n]))
		const byId = new Map(filtered.map(account => [account.id, account]))
		for (const table of [db.tables.publications, db.tables.reviews]) {
			for (const work of table ?? []) {
				const owner = byId.get(work.account_id)
				if (owner && owner.tenant_id === work.tenant_id)
					bytesByAccount.set(owner, bytesByAccount.get(owner)! + BigInt(str(work.size_bytes) || '0'))
			}
		}
		const sort = query.get('sort')
		if (sort) {
			const match = /^(name|used_data_bytes|online_ms|last_active_at|is_beta|product_status|registration_source):(asc|desc)$/.exec(sort)
			if (!match) return reject('账号排序字段或方向无效。')
			const [, field, direction] = match
			const value = (row: Row) => field === 'name' ? str(object(row.display).name || row.id)
				: field === 'used_data_bytes' ? bytesByAccount.get(row)!
					: field === 'online_ms' ? Number(row.online_ms ?? 0)
						: field === 'last_active_at' ? row.last_active_at ? Date.parse(str(row.last_active_at)) : null
							: field === 'is_beta' ? Number(Boolean(row.is_beta)) : str(row[field])
			filtered.sort((a, b) => {
				const left = value(a), right = value(b)
				if (left === null && right !== null) return 1
				if (right === null && left !== null) return -1
				let compared: number
				if (left === right) compared = str(a.id).localeCompare(str(b.id))
				else if (typeof left === 'string' || typeof right === 'string') compared = str(left).localeCompare(str(right), 'zh-CN')
				else compared = left! < right! ? -1 : 1
				return direction === 'asc' ? compared : -compared
			})
		}
		const params = new URLSearchParams(query)
		let currentPage: number | undefined
		if (query.has('page')) {
			const requested = Number(query.get('page')), size = Number(query.get('limit') || 30)
			if (query.get('cursor') || !/^[1-9]\d*$/.test(query.get('page')!) || !Number.isSafeInteger(requested)
				|| !Number.isInteger(size) || size < 1 || size > 100) return reject('账号分页参数无效。')
			currentPage = Math.min(requested, Math.max(1, Math.ceil(filtered.length / size)))
			params.set('cursor', String((currentPage - 1) * size))
			params.set('limit', String(size))
		}
		const result = page(filtered, params)
		return {
			...result, ...(currentPage!==undefined && {page:currentPage}), items: rows(result.items).map(account => ({
				...account, used_data_bytes: bytesByAccount.get(account)!.toString(),
			}))
		}
	}
	if (id === 'export' && method === 'GET') {
		const cell = (value: unknown) => '"' + str(value).replace(/^[=+\-@\t\r]/, m => "'" + m).replaceAll('"', '""') + '"'
		const header = ['小红书号', '账号昵称', '账号ID', '内测标记', '状态', '累计在线分钟', '最近活跃', '注册来源', '注册时间']
		const sources: Record<string, string> = { xiaohongshu: '小红书', invitation: '邀请码', admin: '后台创建' }
		const status: Record<string, string> = { active: '正常', suspended: '已停用', deactivated: '已注销' }
		const data = filtered.map(r => [r.xiaohongshu_id || '未填写', object(r.display).name || '未命名账号', r.id, r.is_beta ? '是' : '否',
		status[str(r.product_status)], Math.floor(Number(r.online_ms) / 60000), r.last_active_at || '', sources[str(r.registration_source)] || '未填写', r.created_at])
		return { filename: '演示客户账号.csv', csv: '\uFEFF' + [header, ...data].map(cells => cells.map(cell).join(',')).join('\r\n') + '\r\n' }
	}
	if (id === 'create' && method === 'POST') {
		const email = str(body.email).toLowerCase().trim(), name = str(body.name).trim()
		if (!name || !/^\S+@\S+\.\S+$/.test(email) || str(body.password).length < 8 || str(body.password).length > 128) reject('请填写名称、有效邮箱和 8–128 位演示密码。')
		if (accounts.some(a => a.email === email)) reject('此邮箱已被使用。', 409)
		const phone = str(body.phone), xiaohongshu = str(body.xiaohongshu_id).trim().toLowerCase()
		if (phone && !/^[+]?[0-9]{7,15}$/.test(phone)) reject('请输入有效的联系电话。')
		if (xiaohongshu && !/^[a-z0-9_]{6,15}$/.test(xiaohongshu)) reject('请输入有效的小红书号。')
		if (xiaohongshu && accounts.some(a => a.xiaohongshu_id === xiaohongshu)) reject('该小红书号已注册。', 409)
		const row: Row = {
			id: 'demo-account-' + crypto.randomUUID(), tenant_id: 'demo', email, phone, xiaohongshu_id: xiaohongshu,
			display: { name, bio: str(body.display_bio), avatar: str(body.display_avatar) }, revision: 1, product_status: 'active',
			is_beta: !!body.is_beta, registration_source: 'admin', created_at: now(), online_ms: 0, days: [], actions: []
		}
		action(row, 'account_create'); accounts.unshift(row); return row
	}
	if (id === 'batch-suspend' && method === 'POST') {
		if (!Array.isArray(body.ids) || !body.ids.length || !str(body.reason).trim()) return reject('请选择账号并填写停用原因。')
		const results = body.ids.map(id => {
			const item = accounts.find(a => a.id === id)
			if (!item || item.product_status !== 'active') return { id, status: 'skipped', reason: '账号不存在或不是正常状态。' }
			Object.assign(item, { product_status: 'suspended', suspension_reason: body.reason, revision: Number(item.revision) + 1 })
			action(item, 'account_suspend', str(body.reason)); return { id, status: 'succeeded' }
		})
		const succeeded = results.filter(r => r.status === 'succeeded').length
		return { succeeded, skipped: results.length - succeeded, results }
	}
	const row = accounts.find(a => a.id === id && a.product_status !== 'deleted')
	if (!row) return reject('账号不存在或无权访问。', 404)
	if (method === 'GET') return { ...row, ...(query.get('before') ? { days: [], next_day: null } : { next_day: null }) }
	if ('expected_status' in body && row.product_status !== body.expected_status) reject('账号状态已变化，请刷新后重试。', 409)
	if (method === 'DELETE') { row.product_status = 'deleted'; action(row, 'account_delete'); return { id, product_status: 'deleted' } }
	if (method !== 'PATCH') return reject('不支持此账号操作。', 405)
	if (row.product_status === 'deactivated') return reject('已注销账号不能修改。', 409)
	if ('revision' in body && body.revision !== row.revision) reject('账号资料已更新，请刷新重试。', 409)
	if ('expected_beta' in body && body.expected_beta !== row.is_beta) reject('账号内测资格已变化。', 409)
	if (body.status) {
		if (!['active', 'suspended'].includes(str(body.status)) || (body.status === 'suspended' && !str(body.reason).trim())) reject('请选择有效状态并填写停用原因。')
		Object.assign(row, { product_status: body.status, suspension_reason: body.status === 'suspended' ? body.reason : '' }); action(row, body.status === 'suspended' ? 'account_suspend' : 'account_enable', str(body.reason))
	} else {
		if (body.email && accounts.some(a => a.id !== id && a.email === body.email)) reject('此邮箱已被使用。', 409)
		const display = object(row.display)
		for (const key of ['name', 'bio', 'avatar']) if ('display_' + key in body) display[key] = body['display_' + key]
		row.display = display
		for (const key of ['email', 'phone', 'xiaohongshu_id', 'is_beta']) if (key in body) row[key] = body[key]
		action(row, 'account_profile_update')
	}
	row.revision = Number(row.revision) + 1; return row
}
function rules(db: DemoDb) { return db.tables.invitePolicies ??= [{ tenant_id: '*', enabled: true, bind_reward: 1_000_000, conversation_reward: 2_000_000, updated_at: '2026-11-16T08:00:00Z' }] }
function inviteResource(ctx: DemoContext): Row {
	const { db, segments, body, query, method } = ctx
	const [module, id] = segments
	const policies = rules(db)
	if (module === 'invite-policy') {
		if (method === 'GET' && id === 'records') return { ...operationPage('invite-policy', policies.filter(r => (!query.get('enabled') || query.get('enabled')!.split(',').includes(String(r.enabled))) && (!query.get('tenant_id') || r.tenant_id === query.get('tenant_id'))), query), managed_tenant: null }
		const tenant = str(body.tenant_id || '*').trim(), row = policies.find(r => r.tenant_id === tenant)
		if (method === 'GET') return row || {}
		if (method !== 'POST' || (id && id !== 'records')) return reject('不支持此邀请规则操作。', 405)
		if (id === 'records' && row) reject('该租户已有邀请规则。', 409)
		if (!tenant || typeof body.enabled !== 'boolean' || [body.bind_reward, body.conversation_reward].some(n => !Number.isSafeInteger(n) || Number(n) < 0)) reject('请填写有效的规则范围和积分奖励。')
		const result = { tenant_id: tenant, bind_reward: body.bind_reward, conversation_reward: body.conversation_reward, enabled: body.enabled, updated_at: now() }
		if (row) Object.assign(row, result); else if (id === 'records') policies.unshift(result); else reject('该规则不存在。', 404)
		return result
	}
	const invites = db.tables.registrationInvites ??= [{ id: 1, code: 'DEMO-XYUNO', share_text: '欢迎参加内测 🎉', state: 'active', revision: 1, policy_tenant_id: '*', created_at: '2026-11-16T08:00:00Z' }]
	if (!id && method === 'GET') {
		const q = (query.get('q') || '').toLowerCase(), status = query.get('status')
		const list = invites.filter(r => (!query.get('policy_tenant_id') || r.policy_tenant_id === query.get('policy_tenant_id'))
			&& (!q || [r.code, r.share_text, r.used_by].some(v => str(v).toLowerCase().includes(q)))
			&& (!status || status.split(',').includes(r.state === 'deleted' ? 'deleted' : r.used_by ? 'used' : str(r.state))))
		return { ...operationPage('registration-invites', list, query), policies: policies.filter(r => r.enabled) }
	}
	if (!id && method === 'POST') {
		const count = Number(body.count)
		if (!Number.isInteger(count) || count < 1 || count > 100 || !str(body.share_text).trim()) reject('请填写邀请文案和 1–100 的数量。')
		if (!policies.some(r => r.tenant_id === body.policy_tenant_id && r.enabled)) reject('邀请规则无效或已停用。', 409)
		const max = invites.reduce((n, r) => Math.max(n, Number(r.id)), 0)
		const items = Array.from({ length: count }, (_, i) => ({
			id: max + i + 1, code: 'DEMO-' + crypto.randomUUID().slice(0, 12).toUpperCase(),
			revision: 1, state: 'active', created_at: now(), share_text: body.share_text, policy_tenant_id: body.policy_tenant_id
		}))
		invites.unshift(...items); return { items }
	}
	const item = invites.find(r => str(r.id) === id)
	if (!item) return reject('邀请码不存在。', 404)
	if (method === 'GET') return item
	if (!['PATCH', 'DELETE'].includes(method)) return reject('不支持此邀请码操作。', 405)
	if (item.revision !== body.revision) reject('邀请码版本已变化，请刷新。', 409)
	if ((method !== 'DELETE' && item.used_by) || item.state === 'deleted') reject('已使用或删除的邀请码不能修改。', 409)
	if (method === 'DELETE') item.state = 'deleted'
	else {
		if ('state' in body && !['active', 'paused'].includes(str(body.state))) reject('邀请码状态无效。')
		if ('share_text' in body && !str(body.share_text).trim()) reject('请输入邀请文案。')
		for (const field of ['share_text', 'state']) if (field in body) item[field] = body[field]
	}
	item.revision = Number(item.revision) + 1
	return item
}
// The demo keeps customers in one table; the local user list is the same data without any live Client read.
function summaryRow(account: Row): Row {
	return { account_id: account.id, tenant_id: account.tenant_id, upstream_user_id: null, display_name: object(account.display).name || null,
		status: account.product_status, registration_source: account.registration_source || null, created_at: account.created_at,
		last_login_at: account.last_active_at || null, first_seen_at: account.created_at, updated_at: account.created_at, revision: '1',
		synced_at: account.last_active_at || account.created_at, sync_state: 'synced', sync_error: null }
}
function summaryResource({ db, segments, method, query }: DemoContext): Row | undefined {
	if (method !== 'GET') return reject('该入口仅支持查询。', 405)
	const accounts = customers(db).filter(row => row.product_status !== 'deleted')
	const [, id] = segments
	if (id) {
		const account = accounts.find(row => row.id === id)
		if (!account) return reject('用户不存在或无权查看。', 404)
		return { ...summaryRow(account), detail: structuredClone(account) }
	}
	const q = (query.get('q') || '').toLowerCase(), status = query.get('status') || ''
	const found = accounts.filter(row => (!status || row.product_status === status)
		&& (!q || [row.id, object(row.display).name].some(value => str(value).toLowerCase().includes(q)))).map(summaryRow)
	return page(found, query)
}
export function demoAccountsProduct(ctx: DemoContext): Row | undefined {
	if (ctx.segments[0] === 'user-summaries') return summaryResource(ctx)
	if (ctx.segments[0] === 'accounts') return accountResource(ctx)
	if (['invite-policy', 'registration-invites'].includes(ctx.segments[0])) return inviteResource(ctx)
}
