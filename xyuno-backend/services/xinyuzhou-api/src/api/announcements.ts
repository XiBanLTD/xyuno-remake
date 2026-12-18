import type { AnnouncementsService } from '../business/announcements/service.js';
import type { AdminRequest } from './router.js';
import { BusinessError } from './errors.js';
import { legacyAsync } from './failures.js';
export const announcementPath = /^\/admin\/v1\/product\/announcements(?:\/([^/]+)(?:\/(publish|offline|schedule|unschedule))?)?\/?$/;
export function announcementsAdmin(service: AnnouncementsService, input: AdminRequest) {
    const match = announcementPath.exec(input.path)!;
    return legacyAsync(() => {
        if (input.method === 'GET' && match[1] === 'summary' && !match[2])
            return service.summary(input.actor, new Map(input.url.searchParams));
        if (input.method === 'GET' && !match[2])
            return service.read(input.actor, match[1], new Map(input.url.searchParams));
        if (input.method === 'GET')
            throw new BusinessError(405, 'method_not_allowed', '不支持此操作。');
        return service.change(input.actor, input.method, match[1], match[2], input.body, input.requestId);
    });
}
