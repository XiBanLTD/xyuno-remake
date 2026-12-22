import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {moderationConnectConfig, type ModerationConnectConfig} from '../../src/runtime/inference-moderation.js';
import {propertyRuns} from './helpers/property.js';

const loopbackHosts = ['localhost', '127.0.0.1', '[::1]'];
const originAllowed = (url: URL) => url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHosts.includes(url.hostname));

/** The pre-change implementation: format, duplicate and retry-switch checks only. */
function previousConfig(env: NodeJS.ProcessEnv): ModerationConnectConfig | undefined {
  const retryText = env.INFERENCE_MODERATION_CONNECT_RETRY;
  if (retryText !== undefined && !['', '0', '1'].includes(retryText)) throw new Error('INFERENCE_MODERATION_CONNECT_RETRY must be 0 or 1');
  const originsText = env.INFERENCE_MODERATION_ORIGINS;
  let origins: string[] | undefined;
  if (originsText) {
    origins = originsText.split(',').map(text => {
      const value = text.trim();
      let url: URL;
      try { url = new URL(value); } catch { throw new Error('INFERENCE_MODERATION_ORIGINS contains an invalid origin'); }
      if (!originAllowed(url)) throw new Error('INFERENCE_MODERATION_ORIGINS requires HTTPS or loopback HTTP origins');
      return url.origin;
    });
    if (new Set(origins).size !== origins.length) throw new Error('INFERENCE_MODERATION_ORIGINS contains duplicate origins');
  }
  const retry = retryText === '1';
  return origins || retry ? {origins, retry} : undefined;
}

const validOrigin = fc.constantFrom(
  'https://a.example', 'https://b.example:8443', 'https://c.example/', ' https://d.example ',
  'http://127.0.0.1:9', 'http://localhost:3000/', 'http://[::1]:8080',
);
const invalidOrigin = fc.constantFrom('http://remote.example', 'ftp://a.example', 'not a url', '');
const originItem = fc.oneof({weight: 4, arbitrary: validOrigin}, {weight: 1, arbitrary: invalidOrigin});
const originsText = fc.array(originItem, {maxLength: 4}).chain(items =>
  items.length === 0 ? fc.constantFrom<string | undefined>(undefined, '') : fc.constant<string | undefined>(items.join(',')));
const retryText = fc.constantFrom<string | undefined>(undefined, '', '0', '1', 'true', '2', ' 1');

const outcome = (run: () => ModerationConnectConfig | undefined) => {
  try { return {value: run()}; } catch (error) { return {error: (error as Error).message}; }
};

// Feature: capacity-remediation, Property 19: 护栏地址配置校验
test('moderationConnectConfig throws only for invalid settings or several origins without retry, and otherwise matches the previous result', () => {
  fc.assert(fc.property(originsText, retryText, (origins, retry) => {
    const env: NodeJS.ProcessEnv = {};
    if (origins !== undefined) env.INFERENCE_MODERATION_ORIGINS = origins;
    if (retry !== undefined) env.INFERENCE_MODERATION_CONNECT_RETRY = retry;
    const previous = outcome(() => previousConfig(env));
    const actual = outcome(() => moderationConnectConfig(env));
    if ('error' in previous) {
      assert.deepEqual(actual, previous);
    } else if ((previous.value?.origins?.length ?? 0) > 1 && retry !== '1') {
      assert.match(String(actual.error), /requires INFERENCE_MODERATION_CONNECT_RETRY=1/);
    } else {
      assert.deepEqual(actual, previous);
    }
  }), propertyRuns);
});
