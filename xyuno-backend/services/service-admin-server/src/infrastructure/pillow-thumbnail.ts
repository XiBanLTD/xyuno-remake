/** Pillow-compatible RGBA thumbnail arithmetic. See LICENSE.Pillow.
 * Content IDs hash encoded pixels, so substituting libvips resize changes IDs.
 */
const precision = 4194304;
const clip = (value: number) => Math.max(0, Math.min(255, value));
function cubic(value: number) {
    const x = Math.abs(value);
    return x < 1 ? (1.5 * x - 2.5) * x * x + 1 : x < 2 ? (((x - 5) * x + 8) * x - 4) * -0.5 : 0;
}
function coefficients(length: number, extent: number, output: number) {
    const scale = Math.fround(extent) / output, filterScale = Math.max(1, scale), support = 2 * filterScale;
    return Array.from({ length: output }, (_, index) => {
        const center = (index + 0.5) * scale;
        const first = Math.max(0, Math.trunc(center - support + 0.5));
        const end = Math.min(length, Math.trunc(center + support + 0.5));
        const weights = Array.from({ length: end - first }, (_, i) => cubic((i + first - center + 0.5) / filterScale));
        const sum = weights.reduce((a, b) => a + b, 0);
        return { first, weights: weights.map(value => { const normalized = sum ? value / sum : value; return Math.trunc(normalized * precision + (normalized < 0 ? -0.5 : 0.5)); }) };
    });
}
function resize(input: Uint8Array, width: number, height: number, extentX: number, extentY: number, targetX: number, targetY: number) {
    const horizontal = coefficients(width, extentX, targetX), vertical = coefficients(height, extentY, targetY);
    const intermediate = new Uint8Array(targetX * height * 4), output = new Uint8Array(targetX * targetY * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < targetX; x++) {
        const { first, weights } = horizontal[x]!;
        for (let c = 0; c < 4; c++) {
            let sum = precision / 2;
            for (let k = 0; k < weights.length; k++) sum += input[(y * width + first + k) * 4 + c]! * weights[k]!;
            intermediate[(y * targetX + x) * 4 + c] = clip(Math.floor(sum / precision));
        }
    }
    for (let y = 0; y < targetY; y++) for (let x = 0; x < targetX; x++) {
        const { first, weights } = vertical[y]!;
        for (let c = 0; c < 4; c++) {
            let sum = precision / 2;
            for (let k = 0; k < weights.length; k++) sum += intermediate[((first + k) * targetX + x) * 4 + c]! * weights[k]!;
            output[(y * targetX + x) * 4 + c] = clip(Math.floor(sum / precision));
        }
    }
    return output;
}
export function pillowThumbnail(input: Uint8Array, width: number, height: number) {
    if (width <= 1024 && height <= 1024) return { bytes: input, width, height };
    const aspect = width / height;
    const round = (value: number, error: (candidate: number) => number) => Math.max(1, error(Math.floor(value)) <= error(Math.ceil(value)) ? Math.floor(value) : Math.ceil(value));
    const targetX = aspect <= 1 ? round(1024 * aspect, n => Math.abs(aspect - n / 1024)) : 1024;
    const targetY = aspect <= 1 ? 1024 : round(1024 / aspect, n => n === 0 ? 0 : Math.abs(aspect - 1024 / n));
    let pixels = new Uint8Array(input);
    for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c++) {
        const product = pixels[i + c]! * pixels[i + 3]! + 128;
        pixels[i + c] = ((product >> 8) + product) >> 8;
    }
    // Pillow 12.1.1 drops reducing_gap in its RGBA -> RGBa recursive resize.
    const output = resize(pixels, width, height, width, height, targetX, targetY);
    for (let i = 0; i < output.length; i += 4) {
        const alpha = output[i + 3]!;
        if (alpha !== 0 && alpha !== 255) for (let c = 0; c < 3; c++) output[i + c] = clip(Math.trunc(output[i + c]! * 255 / alpha));
    }
    return { bytes: output, width: targetX, height: targetY };
}
