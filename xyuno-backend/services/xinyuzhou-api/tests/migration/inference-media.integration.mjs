import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {tone} from '../helpers/opus-tone.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import pg from 'pg';
import {createXinyuzhouServer} from '../../src/runtime/server.js';
const createAppServer=options=>createXinyuzhouServer({config:{postgres:options.postgres,upstream:options.upstream,management:options.management||options.upstream,credentialFile:options.credentialFile,legacyMode:'none',browserSession:options.browserSession},schema:options.businessSchema,inference:options.inference,assetStorage:null});
import {localPilotDatabase} from '../helpers/local-pilot-database.mjs';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import { Database } from '../../src/runtime/legacy-database.js';
import { JobsFacade as JobsService } from '../../src/runtime/jobs.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn) {
  for (let i = 0; i < 250; i++) {
    const result = await fn();
    if (result) return result;
    await wait(20);
  }
  throw new Error('Expected condition did not arrive');
}
const listen = (s) =>
  new Promise((r) =>
    s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)),
  );
async function close(s) {
  clearInterval(s.business?.product.dashboardSampler);
  await new Promise((r) => {
    s.close(r);
    s.closeAllConnections();
  });
  await s.businessClosed;
}

test(
  'business Opus: real WS/PG, streaming before completion, ASR history, isolation, cancellation and media cleanup',
  { timeout: 60000 },
  async (t) => {
    const postgres=process.env.XYUNO_PILOT_LOCAL_PG==='1'?await localPilotDatabase():temporaryPostgres();
  const config = postgres.config,
      schema = 'media_test_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool(
      typeof config === 'string' ? { connectionString: config } : config,
    );
    const mediaDb = new Database(config, schema);
    const maintenance = new JobsService({ db: mediaDb });
    const dir = mkdtempSync(join(tmpdir(), 'webapp2-media-'));
    const calls = [],
      upstreamTasks = new Map(),
      sockets = [];
    let gate = true,
      fail = false,
      outputAudio = tone,
      browser;
    const upstream = http.createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      const send = (data, status = 200) => {
        res.writeHead(status);
        res.end(JSON.stringify(data));
      };
      const token = req.headers.authorization?.slice(7);
      if (!['sk-media.alice', 'sk-media.bob'].includes(token))
        return send({}, 401);
      if (req.url === '/gateway/v1/identity')
        return send({
          tenant_id: 'test',
          user_id: token,
          application_id: 'app-fixture', token_id: token,
          scopes: ['chat:text', 'chat:voice', 'history:read', 'history:write'],
        });
      if (req.url === '/gateway/v1/configurations')
        return send({
          default: 'cfg-test',
          data: [
            { id: 'cfg-test', available: true, application_characters: 0 },
          ],
        });
      if (req.url === '/gateway/v1/capabilities')
        return send({
          models: ['qwen3.7-plus'],
          audio_input: true,
          audio_output: true,
        });
      if (req.url === '/gateway/v1/webapp/consent')
        return send({ accepted: true, version: 'test' });
      if (req.url?.startsWith('/gateway/v1/requests/')) {
        const rid = req.url.split('/')[4],
          task = upstreamTasks.get(rid);
        if (!task) return send({ error: { code: 'request_not_found' } }, 404);
        if (req.url.endsWith('/cancel')) {
          task.status = 'cancelled';
          task.socket.close();
        }
        return send({
          status: task.status,
          result: {
            assistant_text: '你好，窗外下着雨。',
            user_text: task.transcript,
          },
        });
      }
      if (req.url === '/internal/v1/inference')
        return send({
          choices: [{ message: { content: '[]' }, finish_reason: 'stop' }],
        });
      send({}, 404);
    });
    const wsUpstream = new WebSocketServer({ noServer: true });
    upstream.on('upgrade', (req, socket, head) => {
      assert.equal(req.url, '/internal/v1/media');
      assert.match(req.headers['x-xinban-service-token'], /^[a-f0-9]{64}$/);
      wsUpstream.handleUpgrade(req, socket, head, (ws) =>
        wsUpstream.emit('connection', ws),
      );
    });
    wsUpstream.on('connection', (socket) => {
      let upload, account;
      const send = (e) => {
        if (socket.readyState === WebSocket.OPEN)
          socket.send(JSON.stringify(e));
      };
      async function generate(e, input) {
        const audio = outputAudio;
        calls.push({ messages: e.messages, request_id: e.request_id, input, account });
        const task = {
          status: 'running',
          socket,
          transcript: input ? '我想聊聊今天的天气。' : '',
        };
        upstreamTasks.set(e.request_id, task);
        send({ type: 'request.accepted', request_id: e.request_id });
        if (input)
          send({
            type: 'input.transcript.final',
            request_id: e.request_id,
            text: task.transcript,
          });
        if (e.response_modalities === 'text_audio') {
          send({
            type: 'response.audio.start',
            request_id: e.request_id,
            encoding: 'opus',
            channels: 1,
            sample_rate: 16000,
            audio_id: 'aud-test',
          });
          socket.send(audio.subarray(0, Math.floor(audio.length * 0.7)));
        }
        while (gate && socket.readyState === WebSocket.OPEN) await wait(10);
        if (socket.readyState !== WebSocket.OPEN) return;
        if (fail) {
          task.status = 'failed';
          send({
            type: 'response.done',
            request_id: e.request_id,
            status: 'failed',
            error: { code: 'upstream_protocol_error' },
          });
          return;
        }
        if (e.response_modalities === 'text_audio') {
          socket.send(audio.subarray(Math.floor(audio.length * 0.7)));
          send({
            type: 'response.audio.end',
            request_id: e.request_id,
            reason: 'completed',
            audio_id: 'aud-test',
          });
        }
        task.status = 'completed';
        send({
          type: 'response.text.final',
          request_id: e.request_id,
          text: '你好，窗外下着雨。',
        });
        send({
          type: 'response.done',
          request_id: e.request_id,
          status: 'completed',
          usage: { prompt_tokens: 19, completion_tokens: 4 },
        });
      }
      socket.on('message', (bytes, binary) => {
        if (binary) {
          assert.ok(upload);
          upload.chunks.push(Buffer.from(bytes));
          return;
        }
        const e = JSON.parse(bytes);
        if (e.type === 'session.start') {
          account = e.api_key;
          send({ type: 'session.ready' });
        }
        if (e.type === 'text.submit') void generate(e, null);
        if (e.type === 'audio.start') {
          upload = { ...e, chunks: [] };
          send({ type: 'input.audio.ready', request_id: e.request_id });
        }
        if (e.type === 'audio.commit') {
          const data = Buffer.concat(upload.chunks);
          assert.equal(data.subarray(0, 4).toString(), 'OggS');
          void generate(upload, data);
        }
      });
    });
    const originUpstream = await listen(upstream);
    const server = createAppServer({
      credentialFile:join(dir,'fixture.token'),
      database: join(dir, 'workspace.sqlite'),
      postgres: config,
      businessSchema: schema,
      upstream: originUpstream,
    });
    const origin = await listen(server);
    t.after(async () => {
      gate = false;
      for (const s of sockets) s.terminate();
      await browser?.close();
      await close(server);
      for (const s of wsUpstream.clients) s.terminate();
      wsUpstream.close();
      await close(upstream);
      await mediaDb.close();
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
      await postgres.close();
      rmSync(dir, { recursive: true, force: true });
    });
    async function api(
      path,
      body,
      token = 'sk-media.alice',
      method = body === undefined ? 'GET' : 'POST',
      rid = randomUUID(),
    ) {
      const res = await fetch(origin + '/api/v1' + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          'Idempotency-Key': rid,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const result = await res.json();
      assert.ok(res.ok, JSON.stringify(result));
      return result;
    }
    const work = await api('/works', {
      kind: 'character',
      name: '雨天伙伴',
      content: { identity: '每次提到蓝色雨伞。' },
    });
    const conv = await api('/conversations', { work_id: work.id });
    await api('/conversations/' + conv.id + '/memories', {
      text: '秘密钥匙放在茶罐里。',
      enabled: true,
      source_message_ids: [],
    });
    async function connect(token = 'sk-media.alice') {
      const ws = new WebSocket(
        origin.replace('http', 'ws') + '/api/v1/ws',
        'xinban.business.v1',
      );
      sockets.push(ws);
      const events = [];
      ws.on('message', (data, binary) =>
        events.push(binary ? Buffer.from(data) : JSON.parse(data)),
      );
      await new Promise((r, j) => {
        ws.once('open', r);
        ws.once('error', j);
      });
      ws.send(JSON.stringify({ type: 'authenticate', api_key: token }));
      await until(() => events.find((e) => e.type === 'session.ready'));
      return { ws, events };
    }
    const { ws, events } = await connect(),
      rid = randomUUID();
    const revision = (await api('/conversations/' + conv.id)).revision;
    ws.send(
      JSON.stringify({
        type: 'text.submit',
        conversation_id: conv.id,
        expected_revision: revision,
        request_id: rid,
        text: '你好',
        audio: true,
      }),
    );
    await until(() => events.some(Buffer.isBuffer));
    const accepted = events.find((e) => e.type === 'task.accepted');
    assert.ok(accepted);
    assert.equal(
      (await api('/tasks/' + accepted.task_id)).status,
      'running',
      'audio must arrive before final result',
    );
    assert.equal(
      events.some((e) => e.type === 'response.audio.end'),
      false,
    );
    assert.match(JSON.stringify(calls[0].messages), /秘密钥匙/);
    assert.match(JSON.stringify(calls[0].messages), /蓝色雨伞/);
    const bob = await connect('sk-media.bob');
    bob.ws.send(JSON.stringify({ type: 'task.subscribe', request_id: rid }));
    await wait(250);
    assert.equal(bob.events.some(Buffer.isBuffer), false);
    assert.equal(
      bob.events.some((e) => e.type === 'task.done'),
      false,
    );
    gate = false;
    await until(() => events.find((e) => e.type === 'task.done'));
    assert.deepEqual(Buffer.concat(events.filter(Buffer.isBuffer)), tone);
    assert.deepEqual((await mediaDb.query('SELECT usage FROM gateway_token_observations WHERE request_id=$1',
      [calls[0].request_id])).rows[0]?.usage, {prompt_tokens:19,completion_tokens:4});
    assert.equal(
      (await api('/conversations/' + conv.id + '/messages')).items.length,
      2,
    );
    const recorded = await connect(),
      voiceId = randomUUID();
    recorded.ws.send(
      JSON.stringify({
        type: 'audio.start',
        conversation_id: conv.id,
        expected_revision: (await api('/conversations/' + conv.id)).revision,
        request_id: voiceId,
        audio: false,
      }),
    );
    await until(() =>
      recorded.events.find((e) => e.type === 'input.audio.ready'),
    );
    recorded.ws.send(tone);
    recorded.ws.send(
      JSON.stringify({ type: 'audio.commit', request_id: voiceId }),
    );
    const finished = await until(() =>
      recorded.events.find((e) => e.type === 'task.done'),
    );
    assert.equal(finished.status, 'completed', JSON.stringify(finished));
    const history = (await api('/conversations/' + conv.id + '/messages'))
      .items;
    assert.equal(history.at(-2).content, '我想聊聊今天的天气。');
    assert.equal(
      history.some((m) => m.content.includes('语语语')),
      false,
      'budget placeholder never becomes history',
    );
    assert.equal(calls[1].messages.at(-1).content, '');
    assert.equal(
      calls[1].messages.some((m) => m.content === '你好'),
      true,
      'backend supplies actual previous history',
    );
    assert.deepEqual(calls[1].input, tone);
    const beforeFailure = history.length;
    fail = true;
    const bad = await api('/conversations/' + conv.id + '/turns', {
      expected_revision: (await api('/conversations/' + conv.id)).revision,
      input: { text: '失败测试' },
      audio: true,
    });
    await until(async () => {
      const r = await api('/tasks/' + bad.id);
      return r.status === 'failed' && r;
    });
    assert.equal(
      (await api('/conversations/' + conv.id + '/messages')).items.length,
      beforeFailure,
      'partial audio does not commit a turn',
    );
    fail = false;
    gate = true;
    const cancel = await api('/conversations/' + conv.id + '/turns', {
      expected_revision: (await api('/conversations/' + conv.id)).revision,
      input: { text: '取消测试' },
      audio: true,
    });
    await until(() => calls.length === 4);
    assert.equal(
      (await api('/tasks/' + cancel.id + '/cancel', {})).status,
      'cancelled',
    );
    assert.equal(
      (await api('/conversations/' + conv.id + '/messages')).items.length,
      beforeFailure,
    );
    gate = false;

    // Audio input/reply buttons were retired from the current UI. Exercise
    // the retained WS/Opus contract directly; do not claim browser playback.
    gate = true;
    const playbackId=randomUUID(), beforeAudio=events.filter(Buffer.isBuffer).length;
    ws.send(JSON.stringify({type:'text.submit',conversation_id:conv.id,
      expected_revision:(await api('/conversations/'+conv.id)).revision,
      request_id:playbackId,text:'播放一段语音',audio:true}));
    await until(()=>events.filter(Buffer.isBuffer).length>beforeAudio);
    assert.equal(gate,true,'audio chunks arrive before the model finishes');
    gate=false;
    await until(async()=>!(await api('/conversations/'+conv.id)).active_task);
    gate=true;
    const uploadId=randomUUID();
    ws.send(JSON.stringify({type:'audio.start',conversation_id:conv.id,
      expected_revision:(await api('/conversations/'+conv.id)).revision,
      request_id:uploadId,audio:true}));
    await until(()=>events.some(e=>e.type==='input.audio.ready'&&e.request_id===uploadId));
    ws.send(tone);ws.send(JSON.stringify({type:'audio.commit',request_id:uploadId}));
    await until(()=>calls.length===6);
    // Maintenance must retain in-flight input needed for recovery, while it
    // removes recordings and old events of terminal jobs only.
    await mediaDb.query(
      "UPDATE generation_events SET created_at=now()-interval '11 minutes'",
    );
    await maintenance.collectMedia();
    assert.equal(
      (
        await mediaDb.query(
          "SELECT count(*)::int AS n FROM generation_jobs WHERE status='running' AND input ? 'audio_input'",
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (
        await mediaDb.query(
          "SELECT count(*)::int AS n FROM generation_events e JOIN generation_jobs j ON j.id=e.job_id WHERE j.status IN ('completed','failed','cancelled')",
        )
      ).rows[0].n,
      0,
    );
    assert.ok(
      (
        await mediaDb.query(
          "SELECT count(*)::int AS n FROM generation_events e JOIN generation_jobs j ON j.id=e.job_id WHERE j.status='running'",
        )
      ).rows[0].n > 0,
    );
    gate = false;
    await until(async () => {
      const r = await api('/conversations/' + conv.id + '/messages');
      return r.items.length === beforeFailure + 4;
    });
    assert.equal(calls.at(-1).input.subarray(0, 4).toString(), 'OggS');
    assert.ok(calls.at(-1).input.includes(Buffer.from('OpusHead')));
    await maintenance.collectMedia();
    assert.equal(
      (
        await mediaDb.query(
          "SELECT count(*)::int AS n FROM generation_jobs WHERE status IN ('completed','failed','cancelled') AND input ? 'audio_input'",
        )
      ).rows[0].n,
      0,
    );
    assert.equal(
      (
        await mediaDb.query(
          "SELECT count(*)::int AS n FROM generation_steps WHERE request->'audio' ? 'input'",
        )
      ).rows[0].n,
      0,
    );
    assert.equal(
      (await api('/conversations/' + conv.id + '/messages')).items.at(-2)
        .content,
      '我想聊聊今天的天气。',
    );
    const successfulMessages = (
      await api('/conversations/' + conv.id + '/messages')
    ).items.length;
    for (const malformed of [
      Buffer.alloc(40, 0x4b),
      tone.subarray(0, tone.length - 10),
    ]) {
      outputAudio = malformed;
      const task = await api('/conversations/' + conv.id + '/turns', {
        expected_revision: (await api('/conversations/' + conv.id)).revision,
        input: { text: '音频封装验证' },
        audio: true,
      });
      const failed = await until(async () => {
        const value = await api('/tasks/' + task.id);
        return value.status === 'failed' && value;
      });
      assert.equal(failed.error.code, 'unsupported_audio_format');
      assert.equal(
        (await api('/conversations/' + conv.id + '/messages')).items.length,
        successfulMessages,
      );
    }
  },
);
