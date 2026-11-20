import type { WireMessage, RequestBudget } from './types.js';
import { BusinessError, requireValue } from '../rules.js';
import { requestFits } from './request-budget.js';
import { summaryPrompt, summaryTask, summaryRepairPrompt } from './summary-prompt.js';
export function summaryText(output: string, limit: number, measure: (value: string) => number = value => value.length) {
    let value;
    try {
        value = JSON.parse(output);
    }
    catch { }
    requireValue(value && !Array.isArray(value) && value.status === 'ok' &&
        typeof value.summary === 'string' && value.summary.trim() &&
        Object.keys(value).every(key => ['status', 'summary'].includes(key)), 'invalid_summary_output', '摘要未返回有效内容，原文及已有摘要均已保留。', 'upstream');
    const text = value.summary.trim();
    requireValue(!/<\/?(?:os|state|think)\b/i.test(text) &&
        !/^(?:抱歉[，,。！!\s]*|对不起[，,。！!\s]*)?(?:我(?:不能|无法)|无法(?:处理|协助)|不能(?:处理|提供))/u.test(text), 'invalid_summary_output', '摘要未返回有效内容，原文及已有摘要均已保留。', 'upstream');
    requireValue(measure(text) <= limit, 'summary_too_large', '摘要超出预算，原文及已有摘要均已保留。', 'upstream');
    return text;
}
export function summaryRequest(model: string, previous: string, material: string, offset: number, limit: number, budget: RequestBudget, correction = '') {
    const unit = budget.unit === 'estimated_tokens' ? 'UTF-8字节' : 'UTF-16字符';
    const task = summaryTask(limit, unit);
    const request = (end: number) => ({ model, messages: [
            { role: 'system', content: summaryPrompt(limit, unit) + correction },
            { role: 'user', content: JSON.stringify({ task, previous_summary: previous, messages: material.slice(offset, end) }) },
        ] });
    let lo = offset, hi = Math.min(material.length, offset + 5000);
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (requestFits(request(mid).messages, budget))
            lo = mid;
        else
            hi = mid - 1;
    }
    if (lo < material.length && /[\uD800-\uDBFF]/.test(material[lo - 1] || ''))
        lo--;
    const result = request(lo);
    if ((material.length > offset && lo <= offset) || !requestFits(result.messages, budget))
        throw new BusinessError('invalid', 'summary_context_length_exceeded', '摘要资料封装后超出模型预算，原文及已有摘要均已保留。');
    return { request: result, end: lo };
}
export function summaryRepairRequest(original: {
    model: string;
    messages: WireMessage[];
}, output: string, limit: number, attempt: number, budget: RequestBudget, correction = '') {
    const unit = budget.unit === 'estimated_tokens' ? 'UTF-8字节' : 'UTF-16字符';
    const target = Math.max(1, Math.floor(limit * (attempt === 1 ? 0.75 : 0.5)));
    const source = JSON.parse(original.messages[1].content);
    const request = (previous: unknown, material: unknown) => ({ model: original.model, messages: [
            { role: 'system', content: summaryRepairPrompt(target, limit, unit) + correction },
            { role: 'user', content: JSON.stringify({ task: `修正摘要，目标${target}${unit}，最多${limit}${unit}，只返回规定JSON。`, previous_summary: previous, messages: material }) },
        ] });
    let text;
    try {
        text = summaryText(output, Infinity, budget.measure);
    }
    catch (error) {
        if ((error as {
            code?: string;
        }).code !== 'invalid_summary_output')
            throw error;
    }
    if (text) {
        const repair = request(text, '');
        if (requestFits(repair.messages, budget))
            return repair;
    }
    // Malformed or enormous completed output is not a new source of facts. Retry
    // the entire original slice instead of silently truncating the bad result.
    const repair = request(source.previous_summary, source.messages);
    requireValue(requestFits(repair.messages, budget), 'summary_context_length_exceeded', '摘要修正资料超出模型预算，原文及已有摘要均已保留。');
    return repair;
}
