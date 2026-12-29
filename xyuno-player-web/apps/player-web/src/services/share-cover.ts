import { app, businessClient, resolvePortrait } from '../../../../packages/web-shared/src/store';
import { artworkRect } from '../../../../packages/contracts/runtime/artwork-crop.mjs';
import type { RoleArtwork } from '../../../../packages/contracts/types';

type ShareCard = { name: string; cover?: string; imageId?: string; artwork?: RoleArtwork; introduction?: string; tags?: string[] };
async function coverImage(card: ShareCard) {
  const client = businessClient(), owner = app.key;
  let source = card.cover || '';
  let objectUrl = '';
  if (card.imageId?.startsWith('asset_') && client) {
    const blob = await client.api.imageContent(card.imageId);
    if (client !== businessClient() || owner !== app.key) throw new Error('账号已切换，请重新打开分享。');
    objectUrl = URL.createObjectURL(blob);
    source = objectUrl;
  } else if (card.imageId) {
    try { source = await resolvePortrait(card.imageId) || source; } catch { /* Try the supplied cover. */ }
  }
  if (!source) return undefined;
  const image = new Image();
  image.crossOrigin = 'anonymous';
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('封面读取超时')), 12000);
      function finish(error?: Error) {
        clearTimeout(timer); image.onload = null; image.onerror = null;
        if (error) { image.src = ''; reject(error); } else resolve();
      }
      image.onload = () => finish();
      image.onerror = () => finish(new Error('封面无法读取'));
      image.src = source;
    });
    return image;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function textLines(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, height: number, max: number) {
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  let line = '', row = 0;
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    if (ctx.measureText(line + char).width > width && line) {
      if (row === max - 1) {
        while (ctx.measureText(line + '…').width > width) line = [...line].slice(0, -1).join('');
        ctx.fillText(line + '…', x, y + row * height); return;
      }
      ctx.fillText(line, x, y + row++ * height); line = char;
    } else line += char;
  }
  if (line) ctx.fillText(line, x, y + row * height);
}

export async function createShareCover(card: ShareCard, author: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080; canvas.height = 1440;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器无法生成图片，请换用其他浏览器。');
  ctx.scale(3, 3);
  const style = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const paper = color('--paper', '#FFFFFF'), ink = color('--ink', '#49373E');
  const muted = color('--muted', '#816A73'), accent = color('--accent', '#914B68');
  ctx.fillStyle = paper; ctx.fillRect(0, 0, 360, 480);
  let image: HTMLImageElement | undefined;
  try { image = await coverImage(card); }
  catch { throw new Error('封面读取失败，请重试。'); }
  if (image) {
    const region = artworkRect(image.naturalWidth, image.naturalHeight, .75, card.artwork?.cover);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, 360, 290); ctx.clip();
    // Fit the entire chosen 3:4 region; never silently select a different crop.
    const width = 290 * .75;
    ctx.drawImage(image, region.x, region.y, region.width, region.height, (360-width)/2, 0, width, 290);
    ctx.restore();
    const shade = ctx.createLinearGradient(0, 210, 0, 290);
    shade.addColorStop(0, 'transparent'); shade.addColorStop(1, paper);
    ctx.fillStyle = shade; ctx.fillRect(0, 210, 360, 80);
  } else {
    ctx.fillStyle = accent; ctx.globalAlpha = .08; ctx.fillRect(0, 0, 360, 290); ctx.globalAlpha = 1;
    ctx.fillStyle = accent; ctx.font = '500 21px sans-serif';
    textLines(ctx, card.name, 24, 138, 312, 32, 2);
  }
  ctx.textBaseline = 'top'; ctx.fillStyle = ink; ctx.font = '500 21px sans-serif';
  textLines(ctx, card.name, 24, 300, 312, 30, 2);
  ctx.fillStyle = muted; ctx.font = '400 12px sans-serif';
  textLines(ctx, author || '创作者', 24, 365, 312, 18, 1);
  ctx.font = '400 14px sans-serif';
  textLines(ctx, card.introduction || (card.tags || []).join(' · '), 24, 390, 312, 21, 2);
  ctx.fillStyle = accent; ctx.font = '500 15px sans-serif';
  ctx.fillText('芯宇宙', 24, 450);
  ctx.font = '400 12px sans-serif'; ctx.textAlign = 'right';
  ctx.fillText('角色卡分享', 336, 453);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('图片生成失败，请重试。')), 'image/png'));
  return { blob };
}
