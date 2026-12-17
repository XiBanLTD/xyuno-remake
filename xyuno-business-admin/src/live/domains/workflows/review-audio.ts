import { object, str, type Row } from "../../infra/api";

export function audioIds(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))]
    : [];
}

export function reviewAudioAsset(assets: Row, id: string) {
  const asset = object(assets[id]);
  const expires = typeof asset.expires_at === "number" ? asset.expires_at * 1000 : NaN;
  if (asset.id !== id || asset.mime !== "audio/wav" || !Number.isFinite(expires)) return;
  try {
    const url = new URL(str(asset.url));
    if (!url.username && !url.password && (url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
      return { url: url.href, expires };
  } catch {
    return;
  }
}
