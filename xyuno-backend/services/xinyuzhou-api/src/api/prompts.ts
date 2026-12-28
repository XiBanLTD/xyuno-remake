import type { ModelCallerService } from '../business/prompts/callers.js';
import { BusinessError } from './errors.js';
import { legacyAsync } from './failures.js';
import { decodePathSegment } from './path-segment.js';
import type { AdminRequest } from './router.js';
import type { PromptDeliveryService } from '../business/prompts/delivery.js';
import type { PromptsService } from '../business/prompts/service.js';
export const promptPath = /^\/admin\/v1\/product\/prompts(?:\/|$)/;
export function promptsAdmin(service: PromptsService, input: AdminRequest, delivery?:PromptDeliveryService,callers?:ModelCallerService) {
    return legacyAsync(async () => {
        const route = input.path.slice('/admin/v1/product/prompts'.length).split('/').filter(Boolean).map(segment=>decodePathSegment(segment,'invalid_prompt_id','Prompt 编号编码无效。'));
        if(callers&&route[0]==='model-callers'){
            if(input.method==='GET')return callers.read(input.actor,route.slice(1));
            if(input.method==='POST')return callers.write(input.actor,route.slice(1),input.body);
            throw new BusinessError(405,'method_not_allowed','不支持该调用方操作。',{allow:['GET','POST']});
        }
        if(delivery&&(route[0]==='model-connections'||route[0]==='deliveries'||route[3]==='send')) {
            if(input.method==='GET')return delivery.read(input.actor,route);
            if(input.method==='POST'&&input.actor.role!=='superadmin')throw new BusinessError(403,'permission_denied','仅平台超级管理员可管理 Model。');
            if(input.method==='POST')throw new BusinessError(409,'delivery_direction_changed','Model 已调整为调用方读取 Prompt；原出站配置与发送记录仅保留历史查询。');
            throw new BusinessError(405,'method_not_allowed','不支持该发送操作。',{allow:['GET','POST']});
        }
        if (input.method === 'GET') return service.read(input.actor, route, new Map(input.url.searchParams));
        if (input.method === 'POST') return service.write(input.actor, route, input.body, {source_ip:input.sourceIp&&input.sourceIp!=='unknown'?input.sourceIp:null,ip_source:input.sourceIp&&input.sourceIp!=='unknown'?'socket':'unknown'});
        throw new BusinessError(405, 'method_not_allowed', '不支持该提示词操作。', { allow: ['GET', 'POST'] });
    });
}
