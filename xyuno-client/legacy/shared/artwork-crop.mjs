// x/y describe the available travel, not percentages of the uncropped image.
// The same source rectangle drives masks, cover display and static sharing.
export function artworkRect(width, height, aspect = .75, crop = {}) {
  const clamp = (v, min, max, fallback) => Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
  const zoom = clamp(crop?.zoom, 1, 4, 1);
  const w = Math.min(width, height * aspect) / zoom, h = w / aspect;
  return { x: (width - w) * clamp(crop?.x, 0, 1, .5), y: (height - h) * clamp(crop?.y, 0, 1, .5), width: w, height: h };
}
export function artworkStyle(width, height, aspect, crop) {
  if (!(width > 0 && height > 0)) return {};
  const r = artworkRect(width, height, aspect, crop);
  return { position: 'absolute', maxWidth: 'none', maxHeight: 'none', width: `${width/r.width*100}%`, height: `${height/r.height*100}%`,
    left: `${-r.x/r.width*100}%`, top: `${-r.y/r.height*100}%`, objectFit: 'fill' };
}
