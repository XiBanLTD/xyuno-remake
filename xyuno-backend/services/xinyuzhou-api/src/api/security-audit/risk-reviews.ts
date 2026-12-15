import type { AdminRequest } from '../router.js';
import { legacyAsync } from '../failures.js';
import { BusinessError } from '../errors.js';
import type { RiskReviews } from '../../business/security-audit/risk-reviews.js';
export const riskReviewPath = /^\/admin\/v1\/product\/security-audit\/risk-reviews(?:\/|$)/;
export function riskReviewAdmin(service: RiskReviews, input: AdminRequest) {
    return legacyAsync(async () => {
        const path = input.path.replace(/^\/admin\/v1\/product\/security-audit\/risk-reviews/, '').replace(/\/$/, '');
        if (!path && input.method === 'GET')
            return service.list(input.actor, input.url.searchParams);
        const match = /^\/([a-zA-Z0-9_-]+)(\/decision)?$/.exec(path);
        if (match && !match[2] && input.method === 'GET')
            return service.detail(input.actor, match[1]);
        if (match && match[2] && input.method === 'POST')
            return service.decide(input.actor, match[1], input.body);
        throw new BusinessError(404, 'not_found', '风险复核接口不存在。');
    });
}
