// Catalog of the internal APIs that cross the communication nodes. Operators authorize entries from this list
// ("服务间通信 → 授权"); Service Admin expands the chosen ids into rules that both nodes enforce.
// Ids are stable. Add new APIs here; an API that is not in a saved authorization stays refused.
export const serviceApiDirections = ['business-to-client', 'client-to-business'] as const;
export type ServiceApiDirection = typeof serviceApiDirections[number];
export type ServiceApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export const directionNames: Record<ServiceApiDirection, string> = { 'business-to-client': 'Admin → Client', 'client-to-business': 'Client → Admin' };
export interface ServiceApi {
        readonly id: string; readonly direction: ServiceApiDirection; readonly module: string; readonly name: string;
        readonly methods: readonly ServiceApiMethod[]; readonly path: string;
}
export interface ServiceApiRule { id: string; methods: ServiceApiMethod[]; path: string; allowed: boolean }
type Group = [module: string, items: [suffix: string, name: string, methods: ServiceApiMethod[], path: string][]][];
// Business forwards its admin operations to the Client under this prefix (the admin path without /admin/v1).
const admin = (path: string) => '/internal/v1/business-admin/product' + path;
// [id suffix, function, methods, path]
const toClient: Group = [
    ['账号管理', [
        ['accounts.list', '读取客户账号列表', ['GET'], admin('/accounts')],
        ['accounts.export', '导出客户账号', ['GET'], admin('/accounts/export')],
        ['accounts.detail', '读取客户账号详情', ['GET'], admin('/accounts/:id')],
        ['accounts.create', '创建客户账号', ['POST'], admin('/accounts/create')],
        ['accounts.update', '修改资料或停用客户账号', ['PATCH', 'PUT', 'DELETE'], admin('/accounts/:id')],
        ['accounts.batch-suspend', '批量停用客户账号', ['POST'], admin('/accounts/batch-suspend')],
        ['accounts.sk', '查看与重置账号 SK', ['GET', 'POST', 'DELETE'], admin('/accounts/:id/sk')],
        ['accounts.statistics', '读取账号数据统计', ['GET'], admin('/accounts/:id/data-statistics')],
        ['accounts.summary', '读取客户账号摘要', ['GET'], admin('/accounts/:id/summary')],
    ]],
    ['积分发放', [
        ['credit.grants', '查询与发放账号积分', ['GET', 'POST'], admin('/accounts/:id/credit-grants')],
        ['credit.grant-detail', '读取积分发放详情', ['GET'], admin('/accounts/:id/credit-grants/:grant_id')],
        ['credit.execute', '执行积分发放工单', ['POST'], '/internal/v1/credit-grant-orders/execute'],
        ['credit.receipt', '核对积分发放回执', ['POST'], '/internal/v1/credit-grant-orders/receipt'],
    ]],
    ['数据看板与统计', [
        ['overview', '读取运营概览', ['GET'], admin('/overview')],
        ['dashboard.read', '读取数据看板', ['GET'], admin('/dashboard')],
        ['dashboard.settings', '读取与修改看板更新间隔', ['GET', 'PATCH'], admin('/dashboard/settings')],
        ['dashboard.push-weights', '作品推流加精与撤销', ['POST'], admin('/dashboard/push-weights')],
        ['statistics.overview', '读取用户数据统计概览', ['GET'], admin('/data-statistics/overview')],
        ['statistics.users', '读取用户数据统计明细', ['GET'], admin('/data-statistics/users')],
        ['statistics.trends', '读取用户数据统计趋势', ['GET'], admin('/data-statistics/trends')],
        ['model-usage.list', '读取模型用量明细', ['GET'], admin('/model-usage')],
        ['model-usage.summary', '读取模型用量汇总', ['GET'], admin('/model-usage/summary')],
    ]],
    ['计费与价格', [
        ['billing.list', '读取账单与钱包', ['GET'], admin('/billing')],
        ['billing.request', '读取账单请求详情', ['GET'], admin('/billing/request')],
        ['prices', '读取与配置模型价格', ['GET', 'POST', 'PATCH'], admin('/prices')],
        ['purpose-prices', '读取与发布用途价格', ['GET', 'POST'], admin('/purpose-prices')],
        ['benefits', '读取与发布权益策略', ['GET', 'POST'], admin('/benefits')],
    ]],
    ['支付', [
        ['payment-offers', '读取与发布支付商品', ['GET', 'POST'], admin('/payment-offers')],
        ['payment-reviews.conclusion', '记录支付核对结论', ['POST'], admin('/payment-reviews/:id/conclusion')],
    ]],
    ['徽章', [
        ['badges', '读取与管理徽章、发放与收回', ['GET', 'POST'], admin('/badges')],
    ]],
    ['系统通知', [
        ['notices', '读取发送页、发送系统通知', ['GET', 'POST'], admin('/notices')],
        ['notice-batches.decision', '批准或驳回带奖励的通知批次', ['POST'], admin('/notice-batches/:id/decision')],
    ]],
    ['创作者分成', [
        ['creator-revenue', '读取日结与规则、发布分成规则、提交补结与冲正申请', ['GET', 'POST'], admin('/creator-revenue')],
        ['creator-adjustments.decision', '批准或驳回补结与冲正申请', ['POST'], admin('/creator-adjustments/:id/decision')],
    ]],
    ['提示词用途绑定', [
        ['prompt-bindings', '读取用途绑定与最近变更、绑定或解绑已发布提示词版本', ['GET', 'POST'], admin('/prompt-bindings')],
    ]],
    ['提示词测试', [
        ['prompt-tests', '读取提示词测试的状态与回复、解析测试用角色卡、发起一次测试', ['GET', 'POST'], admin('/prompt-tests')],
    ]],
    ['输入风控提示', [
        ['guardrail-label-prompts', '读取输入风控提示、保存新的一版（通用提示、标签提示与处理开关）', ['GET', 'POST'], admin('/guardrail-label-prompts')],
    ]],
    ['作品审核与发布', [
        ['reviews.list', '读取作品审核列表', ['GET'], admin('/reviews')],
        ['reviews.detail', '读取作品审核详情', ['GET'], admin('/reviews/:id')],
        ['reviews.decision', '提交作品审核决定', ['POST'], admin('/reviews/:id/decision')],
        ['publications.list', '读取已发布作品列表', ['GET'], admin('/publications')],
        ['publications.detail', '读取已发布作品详情', ['GET'], admin('/publications/:id')],
        ['publications.stats', '读取已发布作品统计', ['GET'], admin('/publications/:id/stats')],
        ['publications.takedown', '下架已发布作品', ['POST'], admin('/publications/:id/takedown')],
        ['creators.list', '读取创作者申请列表', ['GET'], admin('/creators')],
        ['creators.detail', '读取创作者申请详情', ['GET'], admin('/creators/:id')],
        ['creators.decision', '提交创作者申请决定', ['POST'], admin('/creators/:id/decision')],
        ['publication-reviews.list', '读取待审作品案卷', ['GET'], '/internal/v1/publication-reviews'],
        ['publication-reviews.detail', '读取待审作品案卷详情', ['GET'], '/internal/v1/publication-reviews/:id'],
        ['publication-reviews.decision', '推送作品审核决定', ['POST'], '/internal/v1/publication-reviews/:id/decision'],
        ['case-display', '读取案卷展示数据', ['POST'], '/internal/v1/case-display'],
    ]],
    ['举报与客服', [
        ['reports.list', '读取举报列表', ['GET'], admin('/reports')],
        ['reports.detail', '读取举报详情', ['GET'], admin('/reports/:id')],
        ['reports.resolve', '处理举报', ['POST'], admin('/reports/:id/resolve')],
        ['tickets.list', '读取客服工单列表', ['GET'], admin('/tickets')],
        ['tickets.detail', '读取客服工单详情', ['GET'], admin('/tickets/:id')],
        ['tickets.messages', '回复客服工单', ['POST'], admin('/tickets/:id/messages')],
        ['tickets.receipt', '核实客服普通回复回执', ['GET'], admin('/tickets/:id/receipt')],
        ['tickets.asset', '读取客服工单附件', ['GET'], admin('/tickets/:id/assets/:asset_id')],
        ['tickets.ensure-review', '为客服工单建立审核工单', ['POST'], admin('/tickets/:id/ensure-review')],
        ['tickets.decision', '提交客服工单决定', ['POST'], admin('/tickets/:id/decision')],
    ]],
    ['商品与活动', [
        ['catalog.list', '读取与创建商品', ['GET', 'POST'], admin('/catalog')],
        ['catalog.detail', '读取、修改与删除商品', ['GET', 'PATCH', 'DELETE'], admin('/catalog/:id')],
        ['cdk', '读取与生成兑换码', ['GET', 'POST'], admin('/cdk')],
        ['cdk.export', '导出兑换码', ['GET'], admin('/cdk/export')],
        ['cdk.claims', '读取兑换码领取记录', ['GET'], admin('/cdk/:id/claims')],
        ['cdk.revoke', '作废兑换码', ['POST'], admin('/cdk/:id/revoke')],
        ['activities.list', '读取与创建推广活动', ['GET', 'POST'], admin('/activities')],
        ['activities.detail', '读取、修改与删除推广活动', ['GET', 'PATCH', 'DELETE'], admin('/activities/:id')],
        ['participations.list', '读取活动参与列表', ['GET'], admin('/participations')],
        ['participations.detail', '读取活动参与详情', ['GET'], admin('/participations/:id')],
        ['participations.decision', '提交活动参与审核', ['POST'], admin('/participations/:id/decision')],
    ]],
    ['收益与提现', [
        ['earnings.list', '读取收益列表', ['GET'], admin('/earnings')],
        ['earnings.detail', '读取收益详情', ['GET'], admin('/earnings/:id')],
        ['earnings.settle', '结算收益', ['POST'], admin('/earnings/:id/settle')],
        ['withdrawals.list', '读取提现列表', ['GET'], admin('/withdrawals')],
        ['withdrawals.detail', '读取提现详情', ['GET'], admin('/withdrawals/:id')],
        ['withdrawals.decision', '提交提现审核', ['POST'], admin('/withdrawals/:id/decision')],
    ]],
    ['邀请与注册', [
        ['invite-policy', '读取与配置邀请规则', ['GET', 'POST', 'PATCH'], admin('/invite-policy')],
        ['invite-policy.records', '读取与配置租户邀请规则', ['GET', 'POST', 'PATCH'], admin('/invite-policy/records')],
        ['registration-invites.list', '读取与生成内测邀请码', ['GET', 'POST'], admin('/registration-invites')],
        ['registration-invites.detail', '读取、修改与作废内测邀请码', ['GET', 'PATCH', 'DELETE'], admin('/registration-invites/:id')],
    ]],
    ['公告管理', [
        ['announcements.list', '读取公告列表', ['GET'], admin('/announcements')],
        ['announcements.detail', '读取公告详情', ['GET'], admin('/announcements/:id')],
        ['announcements.create', '创建公告', ['POST'], admin('/announcements')],
        ['announcements.update', '修改公告', ['PATCH'], admin('/announcements/:id')],
        ['announcements.delete', '删除公告草稿', ['DELETE'], admin('/announcements/:id')],
        ['announcements.publish', '发布公告', ['POST'], admin('/announcements/:id/publish')],
        ['announcements.offline', '下线公告', ['POST'], admin('/announcements/:id/offline')],
        ['announcements.schedule', '设置公告定时发布', ['POST'], admin('/announcements/:id/schedule')],
        ['announcements.unschedule', '取消公告定时发布', ['POST'], admin('/announcements/:id/unschedule')],
    ]],
    ['安全审计', [
        ['security-audit-links', '核对安全审计请求的关联账号（系统调用）', ['POST'], admin('/security-audit-links')],
    ]],
    ['内容溯源', [
        ['content-provenance.filing-settings', '读取与保存备案设置', ['GET', 'PUT'], admin('/content-provenance/filing-settings')],
        ['content-provenance.settings', '读取内容溯源设置', ['GET'], admin('/content-provenance/settings')],
        ['content-provenance.records', '读取内容溯源记录列表', ['GET'], admin('/content-provenance/records')],
        ['content-provenance.record', '读取内容溯源记录详情', ['GET'], admin('/content-provenance/records/:id')],
        ['content-provenance.artifact', '下载溯源文件包', ['GET'], admin('/content-provenance/records/:id/artifact')],
        ['content-provenance.original', '下载未标识文本原文', ['GET'], admin('/content-provenance/records/:id/original')],
        ['content-provenance.attachment', '下载带标识成品附件', ['GET'], admin('/content-provenance/records/:id/attachment')],
    ]],
];
const toBusiness: Group = [
    ['实时护栏', [
        ['guardrails.blocked', '补录内容实际阻断回执', ['POST'], '/internal/v1/inference-moderation/blocked'],
        ['guardrails.unavailable', '补录防护服务未确认事件', ['POST'], '/internal/v1/inference-moderation/unavailable'],
        ['guardrails.check', '检查生成输入与输出', ['POST'], '/internal/v1/inference-moderation'],
        ['guardrails.policy', '核对已发布护栏策略', ['GET'], '/internal/v1/guardrail-policies/:ref'],
    ]],
    ['作品词库', [
        ['taxonomy.snapshot', '读取作品词库身份与历史别名（内部）', ['GET'], '/internal/v1/taxonomy/snapshot'],
        ['taxonomy.read', '读取创作与发现作品词库', ['GET'], '/internal/v1/taxonomy'],
    ]],
    ['案卷与审核', [
        ['case.events', '上报案卷事件', ['POST'], '/internal/v1/case-events'],
        ['case.results', '查询案卷审核结果', ['GET'], '/internal/v1/case-results/:domain/:case_id'],
        ['case.generation-results', '批量查询生成案卷审核结果', ['POST'], '/internal/v1/generation-reviews/case-results'],
        ['case.result-notifications', '拉取和确认生成审核结果通知', ['POST'], '/internal/v1/generation-reviews/result-notifications'],
    ]],
    ['用户数据', [
        ['ingest.entities', '上报用户摘要与统计', ['POST'], '/internal/v1/ingest/entities'],
    ]],
    ['数据接入', [
        ['ingest.settings', '读取同步设置', ['GET'], '/internal/v1/ingest/settings'],
        ['ingest.metrics', '上报统计指标', ['POST'], '/internal/v1/ingest/metrics'],
        ['ingest.checkpoints', '上报送达水位', ['POST'], '/internal/v1/ingest/checkpoints'],
    ]],
];
const prefix: Record<ServiceApiDirection, string> = { 'business-to-client': 'b2c.', 'client-to-business': 'c2b.' };
const groups: Record<ServiceApiDirection, Group> = { 'business-to-client': toClient, 'client-to-business': toBusiness };
export const serviceApis: readonly ServiceApi[] = serviceApiDirections.flatMap(direction => groups[direction].flatMap(([module, items]) =>
        items.map(([suffix, name, methods, path]): ServiceApi => Object.freeze({ id: prefix[direction] + suffix, direction, module, name, methods: Object.freeze(methods), path }))));
export const serviceApiById: ReadonlyMap<string, ServiceApi> = new Map(serviceApis.map(api => [api.id, api]));
export function serviceApisOf(direction: ServiceApiDirection) { return serviceApis.filter(api => api.direction === direction); }
export function validateServiceApiIds(direction: string, ids: unknown): ids is string[] {
        if (!(serviceApiDirections as readonly string[]).includes(direction) || !Array.isArray(ids) || new Set(ids).size !== ids.length) return false;
        return ids.every(id => typeof id === 'string' && serviceApiById.get(id)?.direction === direction);
}
/**
 * The rules the nodes enforce for one direction: every catalogued API with whether it is allowed. Listing the refused
 * APIs too lets a node judge a path by its most specific entry. Catalog order keeps equal choices equal.
 */
export function serviceApiRules(direction: ServiceApiDirection, allowedIds: string[]): ServiceApiRule[] {
    if (!validateServiceApiIds(direction, allowedIds)) throw Error('invalid api list');
    const chosen = new Set(allowedIds);
    return serviceApisOf(direction).map(({ id, methods, path }) => ({ id, methods: [...methods], path, allowed: chosen.has(id) }));
}
