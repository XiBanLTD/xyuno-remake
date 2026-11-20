export function publicVoiceMessage(value: unknown) {
    if (typeof value !== 'string')
        return value;
    if (value.startsWith('上游结果已核对；未自动重发，请由原SK用新的操作编号'))
        return '音色处理结果已确认，请重新点击启用或解除绑定。';
    if (value.startsWith('上游应用管理失败（'))
        return '音色服务暂不可用，请稍后重试或联系客服。';
    if (/^试听失败（[^）]+），请稍后重试。$/.test(value))
        return '试听失败，请稍后重试。';
    return value;
}
