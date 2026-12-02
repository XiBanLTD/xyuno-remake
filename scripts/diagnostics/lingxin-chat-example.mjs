#!/usr/bin/env node
/** One Lingxin WebSocket text task. No enterprise AppKey, activation or retries.
 * Run with --help. Keep the state directory: task counters must never be reset.
 * The default CSV contains this project's five newly provisioned test SNs.
 */
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const defaultCsv = join(root, 'outputs/lingxin-xyuno-client-20261202/lingxin-xyuno-client-5keys.csv');
const endpoint = 'wss://eagent.edu-aliyun.com/gw/ws/open/api/v1/agentChat';

function parseCsv(text) {
  const rows = []; let row = [], value = '', quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (ch === ',' || ch === '\n')) {
      row.push(value.replace(/\r$/, '')); value = '';
      if (ch === '\n') { rows.push(row); row = []; }
    } else value += ch;
  }
  if (quoted) throw new Error('CSV 引号未闭合。');
  if (value || row.length) { row.push(value.replace(/\r$/, '')); rows.push(row); }
  const header = rows.shift();
  return rows.filter(row => row.some(Boolean)).map(row => {
    if (row.length !== header.length) throw new Error('CSV 列数与表头不一致。');
    return Object.fromEntries(header.map((name, i) => [name, row[i]]));
  });
}

function authHeaders(config) {
  const timestamp = String(Date.now());
  const canonical = new URLSearchParams({ app_id: config.app_id, sn: config.sn, timestamp }).toString();
  return { app_id: config.app_id, sn: config.sn, timestamp,
    signature: createHmac('sha1', config.license_key).update(canonical).digest('base64') };
}

async function saveState(path, state) {
  const temp = path + '.next';
  await writeFile(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  await rename(temp, path);
}

async function chat(config, appCode, message, taskId, timeoutMs) {
  const require = createRequire(join(root, 'xyuno-backend/services/service-admin-server/package.json'));
  const WebSocket = require('ws'); // Existing locked backend dependency; no new install.
  return new Promise((done, fail) => {
    const ws = new WebSocket(endpoint, { headers: authHeaders(config), handshakeTimeout: 10000, maxPayload: 1024 * 1024 });
    let text = '', finished = false, sentEnd = false, started = false;
    const events = [];
    const timer = setTimeout(() => finish(new Error('等待 task_ended 超时；结果未确认，请勿直接重试。')), timeoutMs);
    function finish(error) {
      if (finished) return;
      finished = true; clearTimeout(timer); ws.terminate();
      if (error) { error.taskSent = started; fail(error); }
      else done({ task_id: taskId, reply: text, events });
    }
    function send(action, payload = {}) {
      ws.send(JSON.stringify({ header: { action, task_id: taskId }, payload }));
    }
    ws.on('open', () => {
      const payload = { input_mode: 'no_voice', ai_app_code: appCode,
        agent_basic_inputs: { user_input: message }, agent_ext_inputs: {} };
      if (config.device_code) payload.biz_parameters = { device_code: config.device_code };
      started = true;
      send('start_task', payload);
    });
    ws.on('error', error => finish(new Error(`WebSocket 连接错误：${error.message}`)));
    ws.on('close', () => finish(new Error('连接在 task_ended 前关闭；结果未确认。')));
    ws.on('message', (data, binary) => {
      if (binary) return; // This example returns text and does not save audio.
      try {
        const event = JSON.parse(data.toString()), header = event.header || {}, payload = event.payload || {};
        if (header.task_id && header.task_id !== taskId) throw new Error('收到其他 task_id 的事件。');
        if (header.code != null && String(header.code) !== '20000001') {
          throw new Error(`灵芯拒绝任务：${header.code} ${header.err_msg || ''}`);
        }
        events.push(header.action);
        if (header.action === 'text_output' && payload.type === 'agent_response_text') {
          if (typeof payload.result !== 'string') throw new Error('文本结果格式错误。');
          text += payload.result;
        }
        if (['audio_response_end', 'task_stage_end'].includes(header.action) && !sentEnd) {
          sentEnd = true; send('end_task');
        }
        if (header.action === 'task_ended') {
          if (!text.trim()) throw new Error('任务结束但没有返回文本。');
          finish();
        } else if (['error', 'task_error', 'task_failed', 'task_terminated'].includes(header.action)) {
          throw new Error(`灵芯任务失败：${header.action} ${header.err_msg || ''}`);
        }
      } catch (error) { finish(error); }
    });
  });
}

async function main() {
  const { values } = parseArgs({ options: {
    csv: { type: 'string', default: defaultCsv }, row: { type: 'string', default: '1' },
    'app-code': { type: 'string' }, message: { type: 'string', default: '你好，请只回复：连接成功。' },
    'device-code': { type: 'string' }, 'state-dir': { type: 'string' },
    timeout: { type: 'string', default: '60' }, check: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(`用法：node scripts/diagnostics/lingxin-chat-example.mjs --app-code <聊天应用Code> [--row 1] [--message "你好"]
--csv <path>        默认读取本批5个专用测试Key CSV，row从1开始
--app-code <code>   必填，也可用 LINGXIN_APP_CODE；不能用 Others_设备型号Code
--device-code      可选，默认读取CSV；也可用 LINGXIN_DEVICE_CODE
--state-dir <dir>  默认CSV目录/.chat-state；保留此目录，不重置已使用SN的计数
--timeout <秒>     默认60秒；任务失败不自动重试
--check            只检查配置，不连接、不增加计数
认证仅需AppID、SN、License；共享企业AppKey不用于此聊天接口。
脚本使用现有backend的ws依赖，先按该项目锁文件安装依赖。`);
    return;
  }
  const appCode = values['app-code'] || process.env.LINGXIN_APP_CODE;
  if (!appCode) throw new Error('缺少聊天应用 AppCode：请传 --app-code 或设置 LINGXIN_APP_CODE。CSV目前未配置AppCode。');
  if (appCode.startsWith('Others_')) throw new Error('Others_ 是设备型号Code，请通过 --device-code 配置，并另外指定聊天应用AppCode。');
  const rowNumber = Number(values.row), timeoutMs = Number(values.timeout) * 1000;
  if (!Number.isSafeInteger(rowNumber) || rowNumber < 1) throw new Error('--row 必须是从1开始的整数。');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 300000) throw new Error('--timeout 需要在0至300秒之间。');
  if (!values.message.trim() || Buffer.byteLength(values.message) > 8192) throw new Error('消息不能为空或超过8192字节。');
  const config = parseCsv(await readFile(resolve(values.csv), 'utf8'))[rowNumber - 1];
  if (!config) throw new Error('CSV不存在所选行。');
  for (const field of ['app_id', 'sn', 'license_key']) if (!config[field]) throw new Error(`CSV缺少 ${field}。`);
  if (!/^[A-Za-z0-9_-]+$/.test(config.sn)) throw new Error('SN含不支持的路径字符。');
  config.device_code = values['device-code'] ?? process.env.LINGXIN_DEVICE_CODE ?? config.device_code;
  if (values.check) {
    console.log(JSON.stringify({ configured: true, sn: config.sn, app_id: config.app_id,
      app_code: appCode, device_code: config.device_code, license_key: '[已从CSV读取，隐藏]', network_called: false }, null, 2));
    return;
  }
  const stateDir = resolve(values['state-dir'] || join(dirname(resolve(values.csv)), '.chat-state'));
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const statePath = join(stateDir, config.sn + '.json'), lockPath = statePath + '.lock';
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') throw new Error('该SN已有任务锁；先核对正在运行或中断的任务，不要并发重试。'); throw error; }
  let state;
  try {
    try { state = JSON.parse(await readFile(statePath, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; state = { session_id: 0, round_id: 0, status: 'unused' }; }
    if (['running', 'unknown'].includes(state.status)) throw new Error('上次任务结果未确认。保留状态并核实，不能自动重试或重置计数。');
    if (!Number.isSafeInteger(state.session_id) || !Number.isSafeInteger(state.round_id) || state.session_id < 0 || state.round_id < 0) throw new Error('计数状态无效，请核对原状态文件。');
    state = { session_id: state.session_id + 1, round_id: state.round_id + 1,
      app_code: appCode, status: 'running', started_at: new Date().toISOString() };
    state.task_id = `${config.sn}^${state.session_id}^${state.round_id}`;
    await saveState(statePath, state); // Persist counters before any supplier task.
    try {
      const result = await chat(config, appCode, values.message, state.task_id, timeoutMs);
      state.status = 'completed'; state.completed_at = new Date().toISOString();
      await saveState(statePath, state);
      console.log(JSON.stringify({ ...result, sn: config.sn, app_code: appCode,
        device_code: config.device_code, state_file: statePath }, null, 2));
    } catch (error) {
      state.status = error.taskSent === false ? 'failed_before_task' : 'unknown';
      state.finished_at = new Date().toISOString();
      await saveState(statePath, state);
      throw new Error(error.message.replaceAll(config.license_key, '[隐藏License]'));
    }
  } finally { await lock.close(); await unlink(lockPath); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
