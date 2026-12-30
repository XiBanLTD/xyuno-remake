// C7 会话内生成图片 × 真实本地 v1 Client：同键只登记一次；提示词先过内容安全检查；成品先私有暂存并送生成送审，
// 审核通过前对玩家完全不可见（任务、素材读取与收件箱都读不到），通过后才给出图片地址；被驳回的不展示；不建回合原单、不动钱包；
// 供应商只用本地桩，不接真实图像服务。视频与计费不做，见设计文档第 13.8 节。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { acting, createBrowser, registerPlayer } from './client-harness';
import { LINGXIN, MODEL, startChatClient } from './chat-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
/** 1×1 PNG：Client 的素材暂存把它转成 webp。 */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==', 'base64');
const visual = {
  calls: [] as any[],
  downloads: 0,
  async generate(request: any) { visual.calls.push(request); return { url: `https://results.invalid/${request.requestId}.png` }; },
  async download() { visual.downloads++; return PNG; },
};
let client: Awaited<ReturnType<typeof startChatClient>>;
let player: Awaited<ReturnType<typeof registerPlayer>>, other: Awaited<ReturnType<typeof registerPlayer>>;
let me: ReturnType<typeof acting>, them: ReturnType<typeof acting>;
let conversation: string, foreign: string;
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const ledgerRows = async () => Number((await client.fixture.db.query(`SELECT count(*) n FROM ${client.fixture.db.schema}_billing.entries`)).rows[0].n);
const turnOrders = async () => Number((await client.fixture.db.query(`SELECT count(*) n FROM ${client.fixture.db.schema}_billing.chat_turns`)).rows[0].n);
let sequence = 0;
async function newConversation(who: ReturnType<typeof acting>) {
  const work = await who.write('/works', 'POST', { kind: 'character', name: '陆时' + sequence++, content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false } });
  return (await who.write('/conversations', 'POST', { work_id: work.id, configuration_id: 'test', model: LINGXIN })).id as string;
}
async function settled(id: string, done: (status: string) => boolean) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const job = await me.read(`/conversations/${conversation}/media/${id}`);
    if (done(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('生成任务没有走到预期状态');
}
const decide = async (jobId: string, status: 'approved' | 'rejected') => {
  const row = (await client.fixture.db.query('SELECT review_id FROM conversation_media_jobs WHERE id=$1', [jobId])).rows[0];
  await client.fixture.db.query("UPDATE generation_reviews SET status=$2,decided_at=now(),reviewed_by='test-reviewer' WHERE id=$1 AND status='pending'", [row.review_id, status]);
};
beforeAll(async () => {
  client = await startChatClient('player_conversation_media', { imageModel: true, visual });
  player = await registerPlayer(client, 'media-maker', createBrowser(client.fixture.base));
  other = await registerPlayer(client, 'media-other');
  // 送审需要案卷归档开启（线上由 Business 控制）；这里只开启开关，审核结论由测试直接写入。
  await client.fixture.db.query('UPDATE case_archive_settings SET enabled=true');
  me = acting(player); them = acting(other);
  conversation = await newConversation(me);
  foreign = await newConversation(them);
}, 120_000);
describe('会话内生成图片', () => {
  test('生成 → 送审 → 审核通过前不可见 → 通过后才有图片地址；同键只登记一次；不扣电', async () => {
    const key = crypto.randomUUID();
    const before = { ledger: await ledgerRows(), orders: await turnOrders(), checks: client.checks.length, calls: visual.calls.length };
    const job = await me.write(`/conversations/${conversation}/media`, 'POST', { operation: 'image.generate', prompt: '雨夜里的钟表铺' }, key);
    expect(job).toMatchObject({ operation: 'image.generate', prompt: '雨夜里的钟表铺', conversation_id: conversation });
    expect((await me.write(`/conversations/${conversation}/media`, 'POST', { operation: 'image.generate', prompt: '雨夜里的钟表铺' }, key)).id).toBe(job.id);
    expect((await failure(() => me.write(`/conversations/${conversation}/media`, 'POST', { operation: 'image.generate', prompt: '别的提示词' }, key)))?.code).toBe('idempotency_conflict');
    const waiting = await settled(job.id, status => status === 'in_review');
    // 供应商只被问了一次，请求键就是任务编号；提示词在此之前过了内容安全检查（当前用户内容）。
    expect(visual.calls.length - before.calls).toBe(1);
    expect(visual.calls.at(-1)).toMatchObject({ requestId: job.id, model: MODEL, prompt: '雨夜里的钟表铺', operation: 'image.generate', references: [] });
    const guard = client.operations(before.checks).filter(item => item.text === '雨夜里的钟表铺');
    expect(guard.map(item => [item.direction, item.input_attribution])).toEqual([['input', 'current_user']]);
    // 审核前：任务里没有任何成品信息，素材读不到，收件箱是空的。
    expect(Object.keys(waiting).sort()).toEqual(['conversation_id', 'created_at', 'id', 'operation', 'prompt', 'status']);
    const stored = (await client.fixture.db.query('SELECT asset_id,review_id,phase FROM conversation_media_jobs WHERE id=$1', [job.id])).rows[0];
    expect(stored.phase).toBe('in_review');
    expect(stored.review_id).toMatch(/^gen_[a-f0-9]{64}$/);
    expect(JSON.stringify(waiting)).not.toContain(stored.asset_id);
    expect((await failure(() => me.read('/assets/' + stored.asset_id)))?.status).toBe(404);
    expect((await me.read('/me/generated-results')).items).toEqual([]);
    expect((await me.read(`/conversations/${conversation}/media`)).items.map((item: any) => item.status)).toContain('in_review');
    // 送审的是同一条生成送审记录：来源、版本、素材都对得上。
    const review = (await client.fixture.db.query('SELECT source_id,source_version,input_text,generated_images,status FROM generation_reviews WHERE id=$1', [stored.review_id])).rows[0];
    expect(review).toMatchObject({ source_id: 'media:' + job.id, source_version: '1', input_text: '雨夜里的钟表铺', generated_images: [stored.asset_id], status: 'pending' });
    // 通过后才可见。
    await decide(job.id, 'approved');
    const shown = await settled(job.id, status => status === 'succeeded');
    expect(shown.image.id).toBe(stored.asset_id);
    expect(shown.image.url).toStartWith('http');
    expect((await me.read('/me/generated-results')).items.map((item: any) => item.id)).toEqual([stored.review_id]);
    // 不是回合：没有回合原单，钱包没有新分录。
    expect(await ledgerRows()).toBe(before.ledger);
    expect(await turnOrders()).toBe(before.orders);
    // 别的账号读不到。
    expect((await failure(() => them.read(`/conversations/${conversation}/media/${job.id}`)))?.status).toBe(404);
    expect(((await them.read(`/conversations/${conversation}/media`)).items ?? []).length).toBe(0);
  }, 120_000);
  test('审核驳回：不展示成品，任务显示「未通过审核」', async () => {
    const job = await me.write(`/conversations/${conversation}/media`, 'POST', { operation: 'image.generate', prompt: '会被驳回的一张' }, crypto.randomUUID());
    await settled(job.id, status => status === 'in_review');
    await decide(job.id, 'rejected');
    const shown = await settled(job.id, status => status === 'rejected');
    expect(shown.error.code).toBe('review_rejected');
    expect(shown.image).toBeUndefined();
    expect((await me.read('/me/generated-results')).items.length).toBe(1);
  }, 120_000);
  test('编辑图片带参考图：参考图只能是自己的，供应商拿到的是它的地址', async () => {
    const asset = await me.upload(new File([PNG], 'ref.png', { type: 'image/png' }));
    const job = await me.write(`/conversations/${conversation}/media`, 'POST', { operation: 'image.edit', prompt: '把背景换成雨夜', asset_ids: [asset.id] }, crypto.randomUUID());
    await settled(job.id, status => status === 'in_review');
    expect(visual.calls.at(-1).references).toHaveLength(1);
    expect(visual.calls.at(-1).references[0]).toStartWith('http');
    const mine = await them.upload(new File([PNG], 'ref.png', { type: 'image/png' }));
    expect((await failure(() => me.write(`/conversations/${conversation}/media`, 'POST', { operation: 'image.edit', prompt: '用别人的图', asset_ids: [mine.id] }, crypto.randomUUID())))?.code).toBe('asset_not_found');
  }, 120_000);
  test('提示词被内容安全检查拒绝：不调用供应商，任务失败', async () => {
    client.rejected.add('被护栏拒绝的提示词');
    const calls = visual.calls.length;
    const job = await me.write(`/conversations/${conversation}/media`, 'POST', { operation: 'image.generate', prompt: '被护栏拒绝的提示词' }, crypto.randomUUID());
    const failed = await settled(job.id, status => status === 'failed');
    expect(failed.error.code).toBe('inference_moderation_unconfirmed');
    expect(visual.calls.length).toBe(calls);
    expect(failed.image).toBeUndefined();
  }, 120_000);
  test('视频不开放；别人的会话 404；参数无效 400', async () => {
    const post = (body: unknown, id = conversation) => failure(() => me.write(`/conversations/${id}/media`, 'POST', body, crypto.randomUUID()));
    expect((await post({ operation: 'video.fromText', prompt: '一段视频' }))?.code).toBe('video_unavailable');
    expect((await post({ operation: 'image.generate', prompt: '别人的会话' }, foreign))?.status).toBe(404);
    expect((await post({ operation: 'image.generate', prompt: '' }))?.code).toBe('invalid_field');
    expect((await post({ operation: 'image.generate', prompt: 'x', extra: 1 }))?.code).toBe('unknown_field');
  }, 120_000);
});
