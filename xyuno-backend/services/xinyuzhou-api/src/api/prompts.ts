import { BusinessError } from './errors.js';
import { legacyAsync } from './failures.js';
import type { AdminRequest } from './router.js';
import type { PromptDeliveryService } from '../business/prompts/delivery.js';
import type { PromptsService } from '../business/prompts/service.js';
export const promptPath = /^\/admin\/v1\/product\/prompts(?:\/|$)/;
export function promptsAdmin(service: PromptsService, input: AdminRequest, delivery?:PromptDeliveryService) {
    return legacyAsync(async () => {
        const route = input.path.slice('/admin/v1/product/prompts'.length).split('/').filter(Boolean).map(decodeURIComponent);
        if(delivery&&(route[0]==='model-connections'||route[0]==='deliveries'||route[3]==='send')) {
            if(input.method==='GET')return delivery.read(input.actor,route);
            if(input.method==='POST')return delivery.write(input.actor,route,input.body,{source_ip:input.sourceIp&&input.sourceIp!=='unknown'?input.sourceIp:null,ip_source:input.sourceIp&&input.sourceIp!=='unknown'?'socket':'unknown'});
            throw new BusinessError(405,'method_not_allowed','不支持该发送操作。');
        }
        if (input.method === 'GET') return service.read(input.actor, route, new Map(input.url.searchParams));
        if (input.method === 'POST') return service.write(input.actor, route, input.body, {source_ip:input.sourceIp&&input.sourceIp!=='unknown'?input.sourceIp:null,ip_source:input.sourceIp&&input.sourceIp!=='unknown'?'socket':'unknown'});
        throw new BusinessError(405, 'method_not_allowed', '不支持该提示词操作。');
    });
}
