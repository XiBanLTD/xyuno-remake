// 角色卡导入（C14）× 真实本地 v1 Client：试运行不建作品，保存走作品创建规则，同键重放，越权不可见，导入后可开会话。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { acting, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let importer: Awaited<ReturnType<typeof registerPlayer>>, bystander: Awaited<ReturnType<typeof registerPlayer>>;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = (player: typeof importer) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
// 每个动作都在对应账号的浏览器里执行（切换 cookie），所以用函数转发而不是持有一个固定的 business。
const business = { read: (path: string) => as(importer).read(path), write: (path: string, method: string, body: unknown, key?: string) => as(importer).write(path, method, body, key) };
const other = { read: (path: string) => as(bystander).read(path) };
beforeAll(async () => {
  client = await startClient('player_card_import');
  importer = await registerPlayer(client, 'importer');
  bystander = await registerPlayer(client, 'bystander');
}, 120_000);
const b64 = (value: string | Buffer) => Buffer.from(value).toString('base64');
const card = (data: Record<string, unknown>, spec = 'chara_card_v2') => JSON.stringify({ spec, data });
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const png = (body: string) => {
  const chunk = (type: string, data: Buffer) => { const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii'); return Buffer.concat([head, data, Buffer.alloc(4)]); };
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('tEXt', Buffer.concat([Buffer.from('chara\0', 'latin1'), Buffer.from(b64(body), 'latin1')])), chunk('IEND', Buffer.alloc(0))]);
};
const importCard = (file: string, extra: Record<string, unknown> = {}, key?: string) => business.write('/card/import', 'POST', { name: 'card', data: file, ...extra }, key);
describe('角色卡导入', () => {
  test('试运行只解析与校验，不建作品，也不要幂等键', async () => {
    const before = (await business.read('/works')).items.length;
    const preview = await importCard(b64(card({ name: '试运行', description: '守灯人', first_mes: '欢迎' })), { dry_run: true });
    expect(preview.work.name).toBe('试运行');
    expect(preview.report.validation).toEqual({ valid: true });
    expect(preview.needsPlacement).toBe(false);
    expect((await business.read('/works')).items.length).toBe(before);
  }, 120_000);
  test('超出保存上限的卡在试运行里说明原因，保存被拒且不留作品', async () => {
    const big = b64(card({ name: '过大', description: '字'.repeat(36000) }));
    const preview = await importCard(big, { dry_run: true });
    expect(preview.report.validation.valid).toBe(false);
    expect(preview.report.validation.code).toBe('character_card_too_large');
    const before = (await business.read('/works')).items.length;
    expect((await failure(() => importCard(big, {}, crypto.randomUUID())))?.code).toBe('character_card_too_large');
    expect((await business.read('/works')).items.length).toBe(before);
  }, 120_000);
  test('JSON、PNG、XML 都保存为本人的作品，字段按卡映射，展示标记不进入', async () => {
    const json = await importCard(b64(card({ name: 'JSON 卡', description: '画师', personality: '安静', scenario: '雨夜', first_mes: '<p onclick="x()">你好</p><script>alert(1)</script>', post_history_instructions: '留白' })), {}, crypto.randomUUID());
    const fromPng = await importCard(b64(png(card({ name: 'PNG 卡', first_mes: '你好' }, 'chara_card_v3'))), {}, crypto.randomUUID());
    const fromXml = await importCard(b64('<mufy-character><元信息><名称>XML 卡</名称></元信息><人设>守灯人</人设><招呼语>欢迎</招呼语></mufy-character>'), { tier: 'extended' }, crypto.randomUUID());
    for (const [result, name] of [[json, 'JSON 卡'], [fromPng, 'PNG 卡'], [fromXml, 'XML 卡']] as const) {
      const work = await business.read('/works/' + result.work_id);
      expect(work.name).toBe(name);
      expect(work.kind).toBe('character');
    }
    const saved = (await business.read('/works/' + json.work_id)).content;
    expect(saved.identity).toBe('画师');
    expect(saved.opening).toBe('你好');
    expect(saved.postHistoryInstruction).toBe('留白');
    expect(JSON.stringify(saved)).not.toMatch(/script|onclick|alert/);
    expect(json.report.warnings.some((item: { code: string }) => item.code === 'DISPLAY_NOT_IMPORTED')).toBe(true);
    expect((await business.read('/works/' + fromXml.work_id)).content.promptTier).toBe('extended');
  }, 120_000);
  test('同键重放返回同一个作品，不重复创建', async () => {
    const file = b64(card({ name: '重放卡', first_mes: '你好' }));
    const key = crypto.randomUUID();
    const first = await importCard(file, {}, key);
    const again = await importCard(file, {}, key);
    expect(again.work_id).toBe(first.work_id);
    expect((await business.read('/works')).items.filter((row: { name: string }) => row.name === '重放卡')).toHaveLength(1);
    expect((await failure(() => importCard(b64(card({ name: '换内容', first_mes: '你好' })), {}, key)))?.code).toBe('idempotency_conflict');
  }, 120_000);
  test('别人看不到导入的作品；多开场白成为故事线；导入的卡可以开会话', async () => {
    const stories = await importCard(b64(card({ name: '多开场', first_mes: '一', alternate_greetings: ['二', '三'] })), {}, crypto.randomUUID());
    expect((await failure(() => other.read('/works/' + stories.work_id)))?.status).toBe(404);
    const work = await business.read('/works/' + stories.work_id);
    expect(work.content.stories.map((line: { opening: string }) => line.opening)).toEqual(['一', '二', '三']);
    const conversation = await business.write('/conversations', 'POST', { work_id: stories.work_id, configuration_id: 'test' });
    expect(conversation.id).toBeTruthy();
  }, 120_000);
  test('坏文件有明确的错误码：普通 PNG、未知格式、非 base64、损坏的 PNG', async () => {
    const plainPng = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0])]);
    expect((await failure(() => importCard(b64(plainPng), { dry_run: true })))?.code).toBe('PNG_WITHOUT_CARD_DATA');
    expect((await failure(() => importCard(b64('hello'), { dry_run: true })))?.code).toBe('unsupported_card_format');
    expect((await failure(() => importCard('***', { dry_run: true })))?.code).toBe('invalid_field');
    expect((await failure(() => importCard(b64(png(card({ name: 'x' })).subarray(0, 30)), { dry_run: true })))?.code).toBe('invalid_card_source');
    expect((await failure(() => importCard(b64('<!DOCTYPE x><mufy-character/>'), { dry_run: true })))?.code).toBe('invalid_card_source');
  }, 120_000);
});
