import {fields, requireValue} from '../rules.js';
import type {GenerationNotificationRequest} from '../../shared/generation-notifications.js';

const caseId = /^gen_[a-f0-9]{64}$/;
const eventId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function generationNotificationRequest(input: unknown): GenerationNotificationRequest {
    fields(input, ['ids', 'acknowledge']);
    const {ids, acknowledge = []} = input;
    requireValue(Array.isArray(ids) && ids.length>0 && ids.length<=100 &&
        ids.every(id => typeof id==='string' && caseId.test(id)), 'invalid_field', '审核 ID 列表无效。');
    requireValue(Array.isArray(acknowledge) && acknowledge.length<=100 &&
        acknowledge.every(id => typeof id==='string' && eventId.test(id)), 'invalid_field', '通知回执 ID 列表无效。');
    return {ids: [...new Set<string>(ids)], acknowledge: [...new Set<string>(acknowledge)]};
}
