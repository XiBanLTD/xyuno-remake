export const CHAT_IMAGE_LIMIT = 4;

const assetId = 'asset_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const validId = new RegExp('^' + assetId + '$', 'i');
const imageLine = new RegExp('^<img data-asset-id="(' + assetId + ')" alt="图片">$');

export function encodeChatImages(text, imageIds) {
  const lines = text ? [text] : [];
  for (const id of imageIds) {
    if (!validId.test(id)) throw new Error('聊天图片标识无效，请重新上传。');
    lines.push(`<img data-asset-id="${id.toLowerCase()}" alt="图片">`);
  }
  return lines.join('\n');
}

// Recognize only the attachment lines appended by the composer. Player prose
// remains plain text, including any other HTML the player may have typed.
export function splitChatImages(text) {
  const imageIds = [];
  let end = text.length;
  while (end > 0) {
    const start = text.lastIndexOf('\n', end - 1) + 1;
    const match = imageLine.exec(text.slice(start, end));
    if (!match) break;
    imageIds.push(match[1]);
    end = Math.max(0, start - 1);
  }
  return { text: text.slice(0, end), imageIds: imageIds.reverse() };
}
