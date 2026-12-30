import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { BusinessError, requireValue } from '../business/rules.js';
import type { PromptTestAccount, PromptTestHost } from '../business/ports/prompt-tests.js';
import type { JobModelTarget } from '../business/ports/jobs.js';
/** The model an operator's prompt test runs on when Platform names none: the Lingxin route, which every snapshot carries. */
const FALLBACK_MODEL = 'qwen3.7-plus';
/**
 * Where the operator's prompt tests run (batch 6, C11). The test account is an ordinary account whose SK is kept in the file named by
 * `PROMPT_TEST_SK_FILE` (as V4 kept `WEBAPP2_PROMPT_TEST_SK`); it is read when a test is queued, so it can be rotated without a restart.
 * The task belongs to that account, never to a player, and the operator reaches it only through the admin API.
 */
export function promptTestHost({ identity, credential, modelTarget, executionModel, file = () => process.env.PROMPT_TEST_SK_FILE }: {
    identity: { authenticate(request: Pick<IncomingMessage, 'headers'>): Promise<PromptTestAccount & Record<string, unknown>> };
    credential: { seal(value: string): string };
    modelTarget?: JobModelTarget;
    executionModel?: (purpose: string, fallback: string | null) => Promise<string | null>;
    file?: () => string | undefined;
}): PromptTestHost {
    return {
        modelTarget,
        seal: value => credential.seal(value),
        model: async () => (await executionModel?.('prompt_test', FALLBACK_MODEL)) ?? FALLBACK_MODEL,
        async account() {
            const path = file();
            requireValue(path, 'prompt_test_account_unconfigured', '尚未配置提示词测试账号（PROMPT_TEST_SK_FILE）。', 'unavailable');
            let sk: string;
            try { sk = readFileSync(path, 'utf8').trim(); }
            catch { throw new BusinessError('unavailable', 'prompt_test_account_unconfigured', '提示词测试账号的凭据文件无法读取。'); }
            requireValue(sk, 'prompt_test_account_unconfigured', '提示词测试账号的凭据文件为空。', 'unavailable');
            const account = await identity.authenticate({ headers: { authorization: `Bearer ${sk}` } });
            requireValue(account.grants.includes('chat:text') && account.grants.includes('history:write'), 'permission_denied', '提示词测试账号缺少聊天权限。', 'forbidden');
            requireValue(!modelTarget || account.tenant_id === modelTarget.tenant_id, 'permission_denied', '提示词测试账号不在本节点的租户内。', 'forbidden');
            return account;
        },
    };
}
