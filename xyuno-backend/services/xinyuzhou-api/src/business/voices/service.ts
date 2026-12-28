import { publicVoiceMessage } from './messages.js';
export { publicVoiceMessage } from './messages.js';
import { fields, requireValue, text } from '../rules.js';
import { plainProse } from '@xinyuzhou/contracts/semantic-prose';
import { stripInnerOs } from '@xinyuzhou/contracts/inner-os';
import type { VoiceAccount, VoiceResult, VoiceRequest, VoicePorts, VoiceStream } from '../ports/voices.js';
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const uuid = (value: unknown) => requireValue(typeof value === 'string' && uuidPattern.test(value), 'idempotency_key_required', '音色操作的请求标识无效，请刷新后重试。');
// Q13/D3: the stream path names a job, not a request, so it is not an idempotency key problem.
const jobId = (value: unknown) => requireValue(typeof value === 'string' && uuidPattern.test(value), 'invalid_id', '音色任务编号无效。');
export function publicVoiceResult(result: VoiceResult) {
    const message = publicVoiceMessage(result?.message);
    return message === result?.message ? result : { ...result, message };
}
export class VoiceUseCase {
    constructor(private readonly ports: VoicePorts) { }
    async call(account: VoiceAccount, request: VoiceRequest) { const read = ['list', 'status', 'audio', 'stream', 'binding_status'].includes(request.action); requireValue(account.grants?.includes(read ? 'history:read' : 'history:write') && (!['preview', 'tts', 'prepare'].includes(request.action) || account.grants?.includes('chat:voice')), 'permission_denied', '当前 SK 无此音色操作权限。', 'forbidden'); return publicVoiceResult(await this.ports.call(account, request)); }
    configurations(account: VoiceAccount) { return this.ports.configurations(account); }
    async registration(account: VoiceAccount, body: unknown, requestId: unknown) {
        uuid(requestId);
        fields(body, ['name', 'data', 'mime', 'model']);
        text(body.name, 'name', 80, true);
        text(body.mime, 'mime', 100, true);
        requireValue(typeof body.data === 'string' && body.data.length <= Math.ceil(MAX_AUDIO_BYTES / 3) * 4 && /^[A-Za-z0-9+/]*={0,2}$/.test(body.data), 'invalid_audio', '音频格式无效或超过 5 MiB，请重新选择文件。', 'payload_too_large');
        const bytes = Buffer.from(body.data, 'base64');
        requireValue(bytes.length <= MAX_AUDIO_BYTES, 'invalid_audio', '音频不能超过 5 MiB。', 'payload_too_large');
        requireValue(bytes.length > 0 && bytes.toString('base64') === body.data, 'invalid_audio', '无效音频。');
        if (body.model !== undefined)
            text(body.model, 'model', 80, true);
        return this.call(account, { action: 'registration', operation_id: requestId, ...body });
    }
    async tts(account: VoiceAccount, body: unknown, requestId: unknown) {
        uuid(requestId);
        fields(body, ['voice_id', 'text', 'conversation_id', 'message_id']);
        text(body.voice_id, 'voice_id', 200, true);
        let content = body.text;
        if (body.message_id || body.conversation_id) {
            requireValue(content === undefined && body.message_id && body.conversation_id, 'invalid_request', '请选择历史消息或提供朗读文本。');
            const result = await this.ports.message(account.id, body.message_id, body.conversation_id);
            requireValue(result, 'not_found', '消息不存在或无权访问。', 'missing');
            content = plainProse(stripInnerOs(result.content));
        }
        if (typeof content === 'string')
            content = stripInnerOs(content);
        text(content, 'text', 2900, true);
        return this.call(account, { action: 'tts', operation_id: requestId, voice_id: body.voice_id, text: content });
    }
    async list(account: VoiceAccount) {
        const canWrite = !!account.grants?.includes('history:write');
        const canSpeak = canWrite && !!account.grants?.includes('chat:voice');
        const configs = await this.configurations(account);
        let owned: VoiceResult | undefined, reason = '';
        try {
            owned = await this.call(account, { action: 'list' });
        }
        catch (error) {
            if (!this.ports.temporaryFailure(error))
                throw error;
            reason = (error as Error).message;
        }
        const catalogConfigs = [...configs];
        for (const item of owned?.configurations || []) {
            if (item.speech_only && !catalogConfigs.some((r) => r.id === item.id))
                catalogConfigs.push(item);
        }
        const resolvedConfigs = catalogConfigs.map((r) => {
            const inherited = owned?.configurations?.find((item) => item.id === r.id);
            return { ...r, voice: r.voice || inherited?.voice || '', label: r.label || inherited?.label || '',
                ...(inherited?.speech_only ? { available: inherited.available, speech_only: true } : {}),
                ...(inherited?.preset ? { preset: true } : {}) };
        });
        const presetCodes = new Set(resolvedConfigs.filter((r) => r.preset).map((r) => r.voice));
        const assigned = resolvedConfigs.filter((r) => r.voice && (r.preset || !presetCodes.has(r.voice))).map((r) => ({ id: r.id, configuration_id: r.id, voice: r.voice, name: r.label || r.name || r.voice,
            ...(r.preset ? { preset: true, description: '预制音色 · 所有用户可用',
                configuration_aliases: resolvedConfigs.filter((old) => !old.preset && old.voice === r.voice).map((old) => old.id) } : {}),
            available: r.available !== false, owned: false, can_delete: false, status: r.available === false ? 'unavailable' : 'completed' }));
        const registrations = (owned?.registrations || []).map((r) => {
            const mapped = assigned.find((item) => item.voice === r.voice_code);
            return { id: r.id, name: r.name || '音色注册任务', voice: r.voice_code, model: r.model, status: r.state || 'pending_reconcile', owned: true,
                available: !!mapped?.available, configuration_id: mapped?.configuration_id || null,
                binding_status: r.binding_status || 'not_bound', has_binding: !!r.has_binding,
                can_delete: canWrite && r.state === 'completed' && !r.has_binding && !mapped,
                description: publicVoiceMessage(r.message) || (mapped ? '' : r.state === 'completed' ? '音色已创建，请先启用后使用。' : '等待注册结果。') };
        });
        return { items: [...assigned, ...registrations], cloning_enabled: !!owned && owned.cloning_enabled !== false,
            registration_available: canWrite && !!owned?.registration_available && owned.cloning_enabled !== false,
            registration_reason: !canWrite ? '当前账号没有创建音色的权限。' : reason || publicVoiceMessage(owned?.registration_reason) || (!owned?.registration_available ? '暂时无法创建音色，请稍后再试。' : ''), max_audio_bytes: MAX_AUDIO_BYTES,
            models: owned?.models || [], preview_available: canSpeak && !!owned, tts_available: canSpeak && !!owned,
            binding_available: canWrite && !!owned,
            max_browser_recording_seconds: owned?.max_browser_recording_seconds || 120,
            tts_mode: 'llm_verbatim_tts', tts_max_characters: 2900, real_standalone_tts: false };
    }
    async stream(account: VoiceAccount, id: unknown, output: VoiceStream) {
        jobId(id);
        let offset: number | undefined = 0, terminal = false;
        // Validate ownership before sending headers. Every subsequent read also rechecks credentials.
        let chunk = await this.call(account, { action: 'stream', id, offset });
        output.start();
        const started = Date.now();
        const write = (value: VoiceResult) => output.write(value);
        try {
            while (!output.closed() && Date.now() - started < 120000) {
                await write(chunk);
                offset = chunk.offset;
                if (chunk.done) {
                    terminal = true;
                    break;
                }
                if (!chunk.data)
                    await new Promise(resolve => setTimeout(resolve, 200));
                if (output.closed())
                    break;
                chunk = await this.call(account, { action: 'stream', id, offset });
            }
            if (!terminal && !output.closed())
                await write({ done: true, status: 'failed', message: '语音连接超时，请重试。' });
        }
        catch {
            if (!output.closed())
                await write({ done: true, status: 'failed', message: '语音连接中断，请重新播放。' });
        }
        finally {
            if (!terminal)
                await this.call(account, { action: 'cancel', id }).catch(() => { });
            if (!output.closed())
                output.end();
        }
    }
}
