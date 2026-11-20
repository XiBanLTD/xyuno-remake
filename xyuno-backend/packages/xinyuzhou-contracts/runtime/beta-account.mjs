// Shared registration and operator backfill validation; IDs are case-insensitive.
export function xiaohongshuError(value) {
  if (typeof value !== 'string' || !value.trim())
    return '请填写小红书号，或切换使用内测邀请码。';
  const id = value.trim();
  if (!/^[a-zA-Z0-9_]+$/.test(id))
    return '小红书号只允许英文字母、数字和下划线，不能含中文、空格或其他符号。';
  if (id.length < 6) return '小红书号太短，需要 6–15 位字符。';
  if (id.length > 15) return '小红书号太长，最多 15 位字符。';
  return '';
}
export const normalizeXiaohongshu = (value) => value.trim().toLowerCase();
