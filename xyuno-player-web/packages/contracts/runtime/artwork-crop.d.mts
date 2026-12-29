export type Crop = { x: number; y: number; zoom: number };
export function artworkRect(width: number, height: number, aspect?: number, crop?: Partial<Crop>): { x: number; y: number; width: number; height: number };
export function artworkStyle(width: number, height: number, aspect: number, crop?: Partial<Crop>): Record<string, string>;
