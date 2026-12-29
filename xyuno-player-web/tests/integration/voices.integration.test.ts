// 1-9 语音：V4 玩家端没有语音界面（主角声音 protagonistVoiceEnabled、单句朗读 sentenceSpeech 均写死关闭，音色库 voiceLib 为 deferred），
// 所以语音只在接口层验证：v1 的 /voices 管理链路、按消息朗读的归属、任务流，用 xinyuzhou-api 的音色上游桩。
import { beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { voiceUpstream } from '../../../xyuno-backend/services/xinyuzhou-api/tests/endpoints/fixtures/voices.mjs';
import { cleanups } from '../cleanup';
import { acting, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let alice: Awaited<ReturnType<typeof registerPlayer>>, bob: Awaited<ReturnType<typeof registerPlayer>>;
let voice: ReturnType<typeof voiceUpstream>;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = (player: typeof alice) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
beforeAll(async () => {
  const directory = mkdtempSync(join(tmpdir(), 'player-voices-')), tokenFile = join(directory, 'management.token'), token = 'v'.repeat(64);
  writeFileSync(tokenFile, token + '\n', { mode: 0o600 });
  const prior = process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE;
  process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE = tokenFile;
  cleanups.push(() => { if (prior === undefined) delete process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE; else process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE = prior; rmSync(directory, { recursive: true, force: true }); });
  voice = voiceUpstream(token);
  client = await startClient('player_voices', { upstreamHandler: voice.handler });
  alice = await registerPlayer(client, 'alice');
  bob = await registerPlayer(client, 'bob');
}, 180_000);
describe('玩家端没有语音界面', () => {
  test('主角声音与单句朗读的开关写死为关，音色库路由为 deferred', async () => {
    const source = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
    expect(source('packages/web-shared/src/services/authoring-features.ts')).toContain('export const protagonistVoiceEnabled = false;');
    expect(source('apps/player-web/src/components/ConversationPanel.vue')).toContain("const sentenceSpeech = computed<false | 'all'>(() => false);");
    const { v1023Capability } = await import('../../packages/web-shared/src/v1023');
    expect(v1023Capability('voiceLib').availability).toBe('deferred');
  });
});
describe('v1 的语音接口', () => {
  let registration: any;
  test('音色列表、注册（同键重放返回原结果）、绑定、预热', async () => {
    const a = as(alice);
    const listed = await a.read('/voices');
    expect(listed).toMatchObject({ registration_available: true, preview_available: true, tts_available: true });
    expect(listed.items[0].voice).toBe('preset-voice');
    const key = randomUUID();
    const body = { name: '我的音色', mime: 'audio/ogg', data: Buffer.from('registration-audio').toString('base64'), model: 'clone-fixture' };
    registration = await a.write('/voices/registrations', 'POST', body, key);
    expect(registration).toMatchObject({ id: key, status: 'completed' });
    expect(await a.write('/voices/registrations', 'POST', body, key)).toEqual(registration);
    expect((await a.write('/voices/' + registration.voice_code + '/binding', 'POST', {}, randomUUID())).bound).toBe(true);
    expect((await a.write('/voices/' + registration.voice_code + '/prepare', 'POST', {}, randomUUID())).prepared).toBe(true);
    // 他人的注册与任务查不到。
    expect((await failure(() => as(bob).read('/voices/registrations/' + registration.id)))?.code).toBe('voice_operation_failed');
  }, 120_000);
  test('朗读：自定义文本与按消息朗读；他人的消息不能朗读；任务音频可读，他人读不到', async () => {
    const a = as(alice);
    const tts = await a.write('/voices/tts', 'POST', { voice_id: registration.voice_code, text: '朗读测试文字' }, randomUUID());
    expect(tts.status).toBe('completed');
    expect(voice.jobs.get(tts.id).text).toBe('朗读测试文字');
    expect((await a.read('/voices/jobs/' + tts.id + '/audio'))).toMatchObject({ mime: 'audio/ogg' });
    expect((await failure(() => as(bob).read('/voices/jobs/' + tts.id + '/audio')))?.code).toBe('voice_operation_failed');
    const work = await a.write('/works', 'POST', { kind: 'character', name: '朗读角色', content: { identity: '温和', opening: '你好' } }, randomUUID());
    const conversation = await a.write('/conversations', 'POST', { work_id: work.id }, randomUUID());
    const message = (await a.read('/conversations/' + conversation.id + '/messages')).items[0];
    const history = await a.write('/voices/tts', 'POST', { voice_id: registration.voice_code, conversation_id: conversation.id, message_id: message.id }, randomUUID());
    expect(voice.jobs.get(history.id).text).toBe('你好');
    const before = voice.calls.length;
    expect((await failure(() => as(bob).write('/voices/tts', 'POST', { voice_id: 'preset-voice', conversation_id: conversation.id, message_id: message.id }, randomUUID())))?.status).toBe(404);
    expect(voice.calls.length).toBe(before);
    expect((await failure(() => a.write('/voices/tts', 'POST', { voice_id: registration.voice_code, text: '字'.repeat(2901) }, randomUUID())))?.code).toBe('invalid_field');
  }, 120_000);
  test('试听任务：完成，且不会被取消', async () => {
    const a = as(alice);
    await a.read('/me');
    const preview = await a.write('/voices/' + registration.voice_code + '/preview', 'POST', {}, randomUUID());
    expect(preview.status).toBe('completed');
    expect(voice.cancelled).toEqual([]);
  }, 120_000);
});
