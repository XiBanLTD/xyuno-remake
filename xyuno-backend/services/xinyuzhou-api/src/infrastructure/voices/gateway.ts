import { publicVoiceMessage } from '../../business/voices/messages.js';
import { readFileSync } from 'node:fs';
import type { VoiceAccount, VoiceRequest, VoiceResult, VoiceConfiguration } from '../../business/ports/voices.js';
export class VoiceTransportError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export class VoiceGateway {
    constructor(readonly upstream: string | undefined, readonly management: string, readonly tokenFile: string | undefined, private readonly bridge?: ((account: VoiceAccount, request: VoiceRequest) => Promise<VoiceResult>)) { }
    async call(account: VoiceAccount, request: VoiceRequest): Promise<VoiceResult> {
        if (this.bridge)
            return this.bridge(account, request);
        let token: string;
        try {
            token = readFileSync(this.tokenFile as string, 'utf8').split(/\r?\n/)[0].trim();
        }
        catch {
            throw new VoiceTransportError(503, 'voice_management_unavailable', '音色服务暂不可用，请稍后重试。');
        }
        if (token.length < 32 || token.length > 256)
            throw new VoiceTransportError(503, 'voice_management_unavailable', '音色服务暂不可用，请稍后重试。');
        let response: Response;
        try {
            response = await fetch(this.management + '/api/internal/business-voices', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000), headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ api_key: account.credential, request }) });
        }
        catch {
            throw new VoiceTransportError(503, 'voice_management_unavailable', '音色服务暂时未响应，请稍后查看任务结果，避免重复提交。');
        }
        let result: VoiceResult & {
            error?: {
                message?: unknown;
            };
        };
        try {
            result = await response.json() as typeof result;
        }
        catch {
            throw new VoiceTransportError(502, 'invalid_voice_response', '音色服务响应不完整。');
        }
        if (!response.ok)
            throw new VoiceTransportError(response.status, 'voice_operation_failed', (publicVoiceMessage(result.error?.message) || '音色操作未完成。') as string);
        return result;
    }
    async configurations(account: VoiceAccount): Promise<VoiceConfiguration[]> {
        let response: Response;
        try {
            response = await fetch(this.upstream + '/gateway/v1/configurations', { headers: { Authorization: 'Bearer ' + account.credential }, redirect: 'error', signal: AbortSignal.timeout(10000) });
        }
        catch {
            throw new VoiceTransportError(503, 'voice_catalog_unavailable', '授权音色列表暂不可用。');
        }
        if (!response.ok) {
            await response.body?.cancel();
            throw new VoiceTransportError(response.status, 'voice_catalog_unavailable', '无法读取当前 SK 授权音色。');
        }
        const result = await response.json() as {
            data?: VoiceConfiguration[];
            items?: VoiceConfiguration[];
        };
        return result.data || result.items || [];
    }
}
