import type { AnnouncementsService } from '../business/announcements/service.js';
import type { AdminRequest } from './router.js';
import { BusinessError } from './errors.js';
import { legacyAsync } from './failures.js';
import { runSegments, when, type Segment } from './route-table.js';
export const announcementPath = /^\/admin\/v1\/product\/announcements(?:\/([^/]+)(?:\/(publish|offline|schedule|unschedule))?)?\/?$/;
interface Announcement {
    input: AdminRequest;
    id: string | undefined;
    action: string | undefined;
}
export function announcementsAdmin(service: AnnouncementsService, input: AdminRequest) {
    const match = announcementPath.exec(input.path)!;
    const segments: Segment<Announcement>[] = [{
        name: 'announcements',
        routes: [
            when(({ input, id, action }) => input.method === 'GET' && id === 'summary' && !action, ({ input }) =>
                service.summary(input.actor, new Map(input.url.searchParams))),
            when(({ input, action }) => input.method === 'GET' && !action, ({ input, id }) =>
                service.read(input.actor, id, new Map(input.url.searchParams))),
            when(({ input }) => input.method === 'GET', () => {
                throw new BusinessError(405, 'method_not_allowed', '不支持此操作。', { allow: ['GET'] });
            }),
            when(() => true, ({ input, id, action }) =>
                service.change(input.actor, input.method, id, action, input.body, input.requestId)),
        ],
    }];
    return legacyAsync(async () => runSegments(segments, { input, id: match[1], action: match[2] }));
}
/** The announcement routes are answered here; every other administrator path goes to `others`. */
export function createAnnouncementDispatcher(service: AnnouncementsService, others: (input: AdminRequest) => Promise<unknown>) {
    const segments: Segment<AdminRequest>[] = [{
        name: 'administrator',
        routes: [
            when(input => announcementPath.test(input.path), input => announcementsAdmin(service, input)),
            when(() => true, others),
        ],
    }];
    return (input: AdminRequest) => runSegments(segments, input);
}
