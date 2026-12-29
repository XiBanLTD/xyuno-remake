import type { ImageSample } from '../image-tone';
import { themeContrast } from './platform-theme';

type RGB = [number, number, number];
type Color = [number, number, number, number];
type Layer = { ink: Color; backgrounds: Color[] };

const palettes = new WeakMap<HTMLIFrameElement, string[][]>();
export function setFramePalette(frame: HTMLIFrameElement, value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 2 ||
      !value.every(row => Array.isArray(row) && row.length && row.length <= 6 &&
        row.every(c => typeof c === 'string' && c.length <= 80 && /^rgba?\([\d., %/]+\)$/.test(c)))) return;
  palettes.set(frame, value);
  frame.dispatchEvent(new Event('reply-palette', { bubbles: true }));
}

function replyFrames(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLIFrameElement>('.conversation-entries iframe.reply-frame'));
}
export function pendingPalette(root: HTMLElement) {
  const frames = replyFrames(root);
  return frames.length && !frames.some(f => palettes.has(f));
}

function over(color: Color, bg: RGB): RGB {
  return bg.map((v, i) => v + (color[i] - v) * color[3]) as RGB;
}

// Evaluate both sides of the existing 58% switch. No slider remapping.
export function chooseBrightness(image: ImageSample, dark: Layer[], light: Layer[]) {
  if (!dark.length) return 30;
  const ink = dark[0].ink;
  const pale = themeContrast([ink[0], ink[1], ink[2]], [0,0,0]) >= 4.5;
  const preferred = pale ? 55 - 30 * image.mean : 130 - 40 * image.mean;
  let best = 30, bestScore = -1, distance = Infinity;
  for (let value = 10; value <= 130; value++) {
    const layers = value <= 58 || image.tone === 'dark' ? dark : light;
    const scene = image.rgb.map(c => Math.min(255, c * value / 100)) as RGB;
    let score = 4.5;
    for (const layer of layers) {
      const bg = layer.backgrounds.reduce<RGB>((base, color) => over(color, base), scene);
      score = Math.min(score, themeContrast(over(layer.ink, bg), bg));
    }
    const delta = Math.abs(value - preferred);
    if (score > bestScore || (score === bestScore && delta < distance)) {
      bestScore = score;
      distance = delta;
      best = value;
    }
  }
  return best;
}

export function initialBrightness(root: HTMLElement, image: ImageSample) {
  const entries = root.querySelector<HTMLElement>('.conversation-entries');
  if (!entries) return 30;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 30;
  function color(value: string): Color {
    ctx!.clearRect(0, 0, 1, 1);
    ctx!.fillStyle = value;
    ctx!.fillRect(0, 0, 1, 1);
    const pixel = ctx!.getImageData(0, 0, 1, 1).data;
    return [pixel[0], pixel[1], pixel[2], pixel[3] / 255];
  }
  const palette = replyFrames(root).map(frame => palettes.get(frame)).find(Boolean);
  if (palette) {
    const layers = palette.map(([ink, ...backgrounds]) => ({ ink: color(ink), backgrounds: backgrounds.map(color) }));
    return chooseBrightness(image, layers, layers);
  }
  const texts: HTMLElement[] = [];
  for (const selector of ['.xyuno-narration', '.xyuno-dialogue', '.xyuno-message']) {
    const el = entries.querySelector<HTMLElement>(selector + ':not(.message.user *)');
    if (el && !texts.some(t => el.contains(t)) && el.textContent?.trim()) texts.push(el);
  }
  if (!texts.length) texts.push(entries.querySelector<HTMLElement>('.xyuno-prose:not(.message.user *)') || entries);
  function read(): Layer[] {
    return texts.map(el => {
      const backgrounds: Color[] = [];
      for (let node: HTMLElement | null = el; node && node !== entries; node = node.parentElement) {
        const bg = color(getComputedStyle(node).backgroundColor);
        if (bg[3]) backgrounds.unshift(bg);
      }
      return { ink: color(getComputedStyle(el).color), backgrounds };
    });
  }
  // The unsaved scene starts at 30%. Probe the other palette synchronously,
  // restoring the DOM before paint and before Vue commits the chosen value.
  const dark = read();
  if (image.tone === 'dark') return chooseBrightness(image, dark, dark);
  const original = root.dataset.tone;
  try {
    root.dataset.tone = 'light';
    return chooseBrightness(image, dark, read());
  } finally {
    if (original === undefined) delete root.dataset.tone;
    else root.dataset.tone = original;
  }
}
