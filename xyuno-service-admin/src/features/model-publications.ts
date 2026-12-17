import type { RecordValue } from '@/api/client';
import { CommandFieldError, type Command } from './command-dialog';
// Publication acknowledges Platform persistence; Client receipts are tracked separately.
export function modelPublicationCommands(row: RecordValue): Command[] {
    const model = String(row.id);
    const path = '/model-catalog/' + encodeURIComponent(model);
    const reason = { key: 'reason', label: '变更原因', required: true };
    const revision = row.revision;
    return [
        ...(['publish', 'disable', 'emergency_disable'] as const).map((action, index): Command => ({
            title: ['发布模型', '发布下架', '紧急停用'][index],
            successMessage: `${['发布', '下架', '紧急停用'][index]}版本已保存，请查看目录快照节点回执。`,
            refreshOnConflict: true, path: path + '/publications', confirm: model,
            hint: '提交后生成 Platform 发布版本；Client 是否生效以节点回执为准。',
            fields: [reason], payload: values => ({ revision, action, reason: values.reason }),
        })),
        { title: '回滚并重新发布', successMessage: '回滚版本已保存，请查看目录快照节点回执。', refreshOnConflict: true, path: path + '/rollback', confirm: model,
            hint: '重新核验当前授权并发布更高版本，Client 生效状态以节点回执为准。',
            fields: [{ key: 'target_version', label: '目标历史版本', kind: 'number', required: true }, reason],
            payload: values => {
                if (!Number.isSafeInteger(values.target_version) || Number(values.target_version) < 1)
                    throw new CommandFieldError('target_version', '请输入有效的正整数版本。');
                return { revision, target_version: values.target_version, reason: values.reason };
            } },
    ];
}
