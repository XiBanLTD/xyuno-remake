// Platform-owned artwork, shared by the host placeholder and the sandbox.
// No author markup or remote URL is accepted here. Uploaded assets still use
// the existing HTTPS-only resolver and are never replaced by this fallback.
export function defaultArtworkImage(preferences: { hue?: number; saturation?: number; mode?: string }) {
  const h = Number.isFinite(preferences.hue) ? Math.max(0, Math.min(360, preferences.hue!)) : 345;
  const s = Number.isFinite(preferences.saturation) ? Math.max(0, Math.min(100, preferences.saturation!)) : 40;
  const dark = preferences.mode === 'dark';
  const color = (factor: number, light: number) => `hsl(${h},${s * factor}%,${light}%)`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400" viewBox="0 0 300 400"><defs><linearGradient id="paper" x2=".5" y2="1"><stop stop-color="${color(dark ? .3 : .7, dark ? 25 : 89)}"/><stop offset="1" stop-color="${color(dark ? .26 : .5, dark ? 11 : 94)}"/></linearGradient><radialGradient id="light" cx=".2" cy="0" r=".8"><stop stop-color="${color(.64, 81)}" stop-opacity=".6"/><stop offset="1" stop-color="${color(.64, 81)}" stop-opacity="0"/></radialGradient></defs><path fill="url(#paper)" d="M0 0h300v400H0z"/><path fill="url(#light)" d="M0 0h300v400H0z"/><path d="M150 162l8 23 16 9-16 9-8 23-8-23-16-9 16-9z" transform="translate(150 194) scale(1.5) translate(-150 -194)" fill="none" stroke="${color(dark ? .8 : .64, dark ? 73 : 43)}" stroke-width="2.5" opacity=".5"/></svg>`;
  // Also percent-encode quotes: this URL is used in CSS strings inside srcdoc.
  return 'data:image/svg+xml,' + encodeURIComponent(svg).replace(/['"()]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}
