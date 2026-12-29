export type ImageTone = 'dark' | 'light';

/**
 * Estimate the readable information-layer treatment for a cover.
 *
 * A null result means the browser could not inspect the pixels (usually an
 * external signed URL without CORS). Callers should keep the safe dark-cover
 * fallback in that case while still rendering the image normally.
 */
export function imageTone(image: HTMLImageElement): ImageTone | null {
  return sampleImage(image)?.tone ?? null;
}

export type ImageSample = { tone: ImageTone; mean: number; rgb: [number, number, number] };
export function sampleImage(image: HTMLImageElement): ImageSample | null {
  if (!image.naturalWidth) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, 0, 0, 32, 32);
    const data = context.getImageData(0, 0, 32, 32).data;
    let sum = 0;
    let weight = 0;
    const rgb: [number, number, number] = [0, 0, 0];
    for (let index = 0; index < data.length; index += 4) {
      const pixel = index / 4;
      const y = Math.floor(pixel / 32);
      const pixelWeight = y >= 21 ? 1.45 : 1;
      sum +=
        ((0.299 * data[index] +
          0.587 * data[index + 1] +
          0.114 * data[index + 2]) /
          255) *
        pixelWeight;
      for (let i = 0; i < 3; i++) rgb[i] += data[index + i] * pixelWeight;
      weight += pixelWeight;
    }
    const mean = sum / weight;
    for (let i = 0; i < 3; i++) rgb[i] /= weight;
    return { mean, rgb, tone: mean >= 0.58 ? 'light' : 'dark' };
  } catch {
    return null;
  }
}
