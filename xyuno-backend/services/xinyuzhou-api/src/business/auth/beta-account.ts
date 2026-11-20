import { BusinessError } from '../rules.js';
import type { AccountStatus, EmailRepository } from '../ports/email.js';
export function unavailableAccount(account: AccountStatus | undefined) {
    if (account?.product_status === 'deleted')
        return new BusinessError('forbidden', 'account_unavailable', '账号已删除，无法登录。', { appeal_available: false });
    return new BusinessError('forbidden', 'account_unavailable', account?.product_status === 'deactivated' ? '账号已注销，无法再次登录。' : `账号已被停用${account?.suspension_reason ? '：' + account.suspension_reason : ''}。可通过客服工单申诉。`, { appeal_available: account?.product_status === 'suspended' }); }
export async function claimXiaohongshu(repository: Pick<EmailRepository, 'lockRegistrationIdentity' | 'findRegistrationOwner'>, value: string) { await repository.lockRegistrationIdentity(value); const owner = await repository.findRegistrationOwner(value); if (!owner)
    return; const status = owner.product_status; throw new BusinessError('conflict', status === 'suspended' ? 'xiaohongshu_suspended' : status === 'deactivated' ? 'xiaohongshu_deactivated' : 'xiaohongshu_registered', status === 'suspended' ? '该小红书号已被停用，不能再次注册，请联系客服申诉。' : status === 'deactivated' ? '该小红书号关联账号已注销，不可再次注册。' : '该小红书号已注册，请直接登录；如有疑问请联系客服。'); }
