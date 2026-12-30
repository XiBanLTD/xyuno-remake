import { accountCreditGrantPath } from '../../business/product/account-credit-grant.js';
import { adminResourceKinds, type AdminReadOperation, type AdminResource, type AdminRoute, type AdminSnapshotRead, type AdminWriteOperation } from '../../business/ports/product-operations-admin.js';
import { select, when } from '../route-table.js';
/**
 * Names the operation a product admin request asks for, from the method and the path with the `/admin/v1/product` prefix removed.
 * The business layer receives this name and the path parameters instead of matching paths itself; the raw method and path still travel
 * with the request because the idempotency fingerprint and the audit label are built from them.
 *
 * Each table keeps the order of the `if` chain it replaced, and the last entry answers for every path no earlier entry took.
 * Predicates are written on `path` or `parts` exactly as that chain wrote them (`parts` drops empty segments, `path` does not).
 */
interface Request {
    path: string;
    parts: string[];
}
const cdkClaimsPath = /^\/cdk\/([^/]+)\/claims$/;
const cdkRevokePath = /^\/cdk\/([^/]+)\/revoke$/;
const ticketReceiptPath = /^\/tickets\/[^/]+\/receipt$/;
const statisticsAccountPath = /^\/accounts\/[^/]+\/data-statistics$/;
const pricesPath = /^\/(?:prices|purpose-prices|benefits|payment-offers)(?:\/|$)/;
const creditOrderPaths = ['/internal/v1/credit-grant-orders/execute', '/internal/v1/credit-grant-orders/receipt'];
const statisticsViews = {
    '/data-statistics/overview': 'overview', '/data-statistics/users': 'users', '/data-statistics/trends': 'trends', '/model-usage/summary': 'model-summary',
} as const;
const isStatistics = (path: string) => Object.hasOwn(statisticsViews, path) || statisticsAccountPath.test(path);
const first = (name: string) => ({ parts }: Request) => parts[0] === name;
const isCdk = ({ path }: Request) => path === '/cdk' || path.startsWith('/cdk/');
const sortScope = ({ path, parts }: Request) => path === '/invite-policy/records' ? 'invite-policy' : parts.length === 1 ? parts[0] : '';
const listed = (request: Request, operation: object) => ({ ...operation, resource: request.parts[0], sortScope: sortScope(request) });
/**
 * Q13/D3 (T16-1, T16-4): a list read answers for its own path only. A path with extra segments, such as `/catalog/{x}` or `/overview/{x}`, no longer
 * falls back to the list; it is `unmatched`, which the business layer answers with 404 after the list validation, as it does for an unmatched write.
 */
const readOperations = [
    when<Request>(isCdk, ({ path }) => ({ name: 'cdk', claims: cdkClaimsPath.exec(path)?.[1] })),
    when<Request>(({ path }) => path === '/tickets/events', () => ({ name: 'ticket-events' })),
    when<Request>(({ path }) => ticketReceiptPath.test(path), ({ path }) => ({ name: 'ticket-receipt', ticket: path.split('/')[2] })),
    when<Request>(({ path }) => isStatistics(path), ({ path }) => statisticsAccountPath.test(path)
        ? { name: 'statistics', view: 'account', account: path.split('/')[2] }
        : { name: 'statistics', view: statisticsViews[path as keyof typeof statisticsViews], account: '' }),
    when<Request>(({ path }) => path === '/dashboard/settings', request => listed(request, { name: 'dashboard-settings' })),
    when<Request>(({ path }) => path === '/dashboard', request => listed(request, { name: 'dashboard' })),
    when<Request>(({ parts }) => parts[0] === 'publications' && !!parts[1] && parts[2] === 'stats', request => listed(request, { name: 'publication-stats', publication: request.parts[1] })),
    when<Request>(first('publications'), request => listed(request, { name: 'publications', publication: request.parts[1] })),
    when<Request>(({ path }) => path === '/model-usage' || path === '/billing/request', request => listed(request, { name: 'model-usage', detail: request.path === '/billing/request' })),
    when<Request>(({ path }) => path === '/billing', request => listed(request, { name: 'billing' })),
    when<Request>(({ path }) => path === '/invite-policy/records', request => listed(request, { name: 'invite-policy-records' })),
    when<Request>(({ path }) => path === '/invite-policy', request => listed(request, { name: 'invite-policy' })),
    when<Request>(({ path }) => path === '/prices', request => listed(request, { name: 'prices', root: true })),
    when<Request>(({ path }) => path === '/purpose-prices' || path === '/benefits', request => listed(request, { name: request.path === '/benefits' ? 'benefits' : 'purpose-prices' })),
    when<Request>(({ path }) => path === '/payment-offers', request => listed(request, { name: 'payment-offers' })),
    when<Request>(({ path }) => path === '/badges', request => listed(request, { name: 'badges' })),
    when<Request>(({ path }) => path === '/prompt-bindings', request => listed(request, { name: 'prompt-bindings' })),
    when<Request>(({ path }) => path === '/guardrail-label-prompts', request => listed(request, { name: 'guardrail-label-prompts' })),
    when<Request>(({ path }) => path === '/prompt-tests', request => listed(request, { name: 'prompt-tests' })),
    when<Request>(({ path }) => path === '/notices', request => listed(request, { name: 'notices' })),
    when<Request>(({ path }) => path === '/creator-revenue', request => listed(request, { name: 'creator-revenue' })),
    when<Request>(({ parts }) => parts[0] === 'tickets' && !parts[1], request => listed(request, { name: 'tickets' })),
    when<Request>(({ parts }) => parts[0] === 'tickets' && !!parts[1] && parts[2] === 'assets', request => listed(request, { name: 'ticket-asset', ticket: request.parts[1], asset: request.parts[3] })),
    when<Request>(({ path }) => path === '/overview', request => listed(request, { name: 'overview' })),
    when<Request>(({ parts }) => (adminResourceKinds as readonly string[]).includes(parts[0]), request => listed(request, { name: 'resource', kind: request.parts[0] as AdminResource, id: request.parts[1] })),
    when<Request>(first('accounts'), request => listed(request, { name: 'accounts', parts: request.parts })),
    when<Request>(({ path }) => path === '/activities' || path === '/catalog', request => listed(request, { name: request.path === '/activities' ? 'activities' : 'catalog' })),
    when<Request>(() => true, request => listed(request, { name: 'unmatched' })),
];
const writeOperations = [
    when<Request>(isCdk, ({ path }) => ({ name: 'cdk', revoke: cdkRevokePath.exec(path)?.[1] })),
    when<Request>(({ path }) => path === '/dashboard/settings', () => ({ name: 'dashboard-settings' })),
    when<Request>(({ parts }) => parts[0] === 'dashboard' && parts[1] === 'push-weights', () => ({ name: 'dashboard-push-weights' })),
    when<Request>(first('publications'), ({ parts }) => ({ name: 'publication-takedown', publication: parts[1] })),
    when<Request>(first('invite-policy'), ({ path }) => ({ name: 'invite-policy', create: path === '/invite-policy/records' })),
    when<Request>(first('prices'), () => ({ name: 'prices' })),
    when<Request>(first('purpose-prices'), () => ({ name: 'purpose-prices' })),
    when<Request>(first('benefits'), () => ({ name: 'benefits' })),
    when<Request>(first('payment-offers'), () => ({ name: 'payment-offers' })),
    when<Request>(first('badges'), () => ({ name: 'badges' })),
    when<Request>(({ parts }) => parts[0] === 'prompt-bindings' && parts.length === 1, () => ({ name: 'prompt-bindings' })),
    when<Request>(({ parts }) => parts[0] === 'guardrail-label-prompts' && parts.length === 1, () => ({ name: 'guardrail-label-prompts' })),
    when<Request>(({ parts }) => parts[0] === 'prompt-tests' && parts.length === 1, () => ({ name: 'prompt-tests' })),
    when<Request>(({ parts }) => parts[0] === 'notices' && parts.length === 1, () => ({ name: 'notices' })),
    when<Request>(({ parts }) => parts[0] === 'creator-revenue' && parts.length === 1, () => ({ name: 'creator-revenue' })),
    when<Request>(({ parts }) => parts[0] === 'creator-adjustments' && parts[2] === 'decision', ({ parts }) => ({ name: 'creator-adjustment', adjustment: parts[1] })),
    when<Request>(({ parts }) => parts[0] === 'notice-batches' && parts[2] === 'decision', ({ parts }) => ({ name: 'notice-batch', batch: parts[1] })),
    when<Request>(({ parts }) => parts[0] === 'payment-reviews' && parts[2] === 'conclusion', ({ parts }) => ({ name: 'payment-review', review: parts[1] })),
    when<Request>(first('reviews'), ({ parts }) => ({ name: 'review-decision', review: parts[1] })),
    when<Request>(first('participations'), ({ parts }) => ({ name: 'participation-decision', participation: parts[1] })),
    when<Request>(first('earnings'), ({ parts }) => ({ name: 'earning-settle', earning: parts[1] })),
    when<Request>(first('creators'), ({ parts }) => ({ name: 'creator-decision', creator: parts[1] })),
    when<Request>(first('reports'), ({ parts }) => ({ name: 'report-resolve', report: parts[1] })),
    // Q13/D3 (T16-5): the third segment is one of the three ticket actions; any other value is `unmatched` (404) instead of a message.
    when<Request>(({ parts }) => parts[0] === 'tickets' && ['messages', 'ensure-review', 'decision'].includes(parts[2]), ({ parts }) => ({ name: 'ticket', ticket: parts[1],
        action: parts[2] === 'ensure-review' ? 'ensure-review' : parts[2] === 'decision' ? 'decision' : 'message' })),
    when<Request>(first('withdrawals'), ({ parts }) => ({ name: 'withdrawal-decision', withdrawal: parts[1] })),
    when<Request>(first('accounts'), ({ parts }) => ({ name: 'accounts', parts })),
    when<Request>(first('catalog'), ({ parts }) => ({ name: 'catalog', resource: parts[1] })),
    when<Request>(first('activities'), ({ parts }) => ({ name: 'activities', resource: parts[1] })),
    when<Request>(() => true, () => ({ name: 'unmatched' })),
];
function snapshotRead(path: string): AdminSnapshotRead {
    if (isStatistics(path)) return 'always';
    if (path === '/accounts') return 'paged-accounts';
    return path === '/reviews' || path === '/publications' ? 'sized-works' : null;
}
export const adminReadOperation = (path: string): AdminReadOperation =>
    select(readOperations, { path, parts: path.split('/').filter(Boolean) }) as AdminReadOperation;
export const adminWriteOperation = (path: string): AdminWriteOperation =>
    select(writeOperations, { path, parts: path.split('/').filter(Boolean) }) as AdminWriteOperation;
/** Classifies a request the admission table accepted. `path` has the prefix and one trailing slash removed. */
export function adminRoute(method: string, path: string): AdminRoute {
    const prices = pricesPath.test(path);
    const grant = accountCreditGrantPath.exec(path);
    if (method === 'POST' && path === '/security-audit-links') return { prices, action: { kind: 'audit-links' } };
    if (method === 'GET' && grant?.[2]) return { prices, action: { kind: 'credit-receipt', account: grant[1], operation: grant[2] } };
    if (method === 'POST' && creditOrderPaths.includes(path)) return { prices, action: { kind: 'credit-order', receipt: path.endsWith('/receipt') } };
    if (method === 'GET') return { prices, action: { kind: 'read', operation: adminReadOperation(path), snapshot: snapshotRead(path), dashboard: path.startsWith('/dashboard') } };
    return { prices, action: { kind: 'write', operation: adminWriteOperation(path), audited: !path.startsWith('/publications/') && !path.startsWith('/accounts/') } };
}
