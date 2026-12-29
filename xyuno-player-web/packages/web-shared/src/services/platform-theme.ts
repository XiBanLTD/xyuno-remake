// Platform chrome only. Author iframe palettes keep their existing contract.
type RGB = [number, number, number];
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export function themeRgb(h: number, s: number, l: number): RGB {
  h = ((h % 360) + 360) % 360; s = clamp(s, 0, 100) / 100; l /= 100;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(h / 60 % 2 - 1)), m = l - c / 2;
  const rgb = h < 60 ? [c,x,0] : h < 120 ? [x,c,0] : h < 180 ? [0,c,x] : h < 240 ? [0,x,c] : h < 300 ? [x,0,c] : [c,0,x];
  return rgb.map(v => (v + m) * 255) as RGB;
}
export function themeContrast(a: RGB, b: RGB) {
  const lum = (rgb: RGB) => rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s,v,i) => s + v * [.2126,.7152,.0722][i], 0);
  const x = lum(a), y = lum(b); return (Math.max(x,y) + .05) / (Math.min(x,y) + .05);
}
const mix = (a: RGB, b: RGB, alpha: number): RGB => a.map((v,i) => v * clamp(alpha,0,1) + b[i] * (1-clamp(alpha,0,1))) as RGB;
// Change lightness only, retaining the specification's hue and saturation.
function readable(h: number, s: number, preferred: number, backgrounds: RGB[]) {
  const score = (l: number) => Math.min(...backgrounds.map(bg => themeContrast(themeRgb(h,s,l), bg)));
  if (score(preferred) >= 5) return preferred;
  for (let d = .25; d <= 100; d += .25) {
    for (const l of [preferred-d, preferred+d]) if (l >= 0 && l <= 100 && score(l) >= 5) return l;
  }
  return score(0) >= score(100) ? 0 : 100;
}
export function platformTheme(p: { hue: number; saturation: number; glass: number; mode: string }) {
  const h = Number.isFinite(p.hue) ? p.hue : 345, s = clamp(Number.isFinite(p.saturation) ? p.saturation : 40,0,100);
  // Preserve persisted 0–100 preferences and the author-frame ABI. UI exposes
  // sixteen steps; only platform chrome translates them to g = 0…16.
  const g = clamp(Number.isFinite(p.glass) ? p.glass / 100 : .375,0,1), dark = p.mode === 'dark';
  const tokens: Record<string,string> = { '--hue':String(h), '--saturation':s+'%', '--glass-k':String(g), '--glass-blur':44*g+'px', '--glass-sat':String(1+.85*g), '--glass-bright':String(1+(1-g)*.04), '--glass-a-btn':String(.26*g), '--glass-a-btn-solid':String(.70+.30*g), '--glass-a-danger':String(.88+.12*g), '--glass-sheen':String(.05+.41*g), '--glass-rim-blur':1+15*g+'px', '--glass-rim-spread':-.6-6.4*g+'px' };
  // Approved §17 white-light ceiling: change only fill lightness, leaving
  // the hue, saturation coefficients and alpha ladder intact. A little
  // headroom accounts for the translucent paper and the inset highlight.
  let fill = 97;
  while (Math.max(...themeRgb(h,s*.46,fill)) > 246) fill -= .05;
  tokens['--glass-fill-top'] = fill.toFixed(2)+'%';
  tokens['--glass-fill-mid'] = (fill-2).toFixed(2)+'%';
  tokens['--glass-fill-bottom'] = (fill-.5).toFixed(2)+'%';
  tokens['--overlay-lit'] = dark ? '16%' : fill.toFixed(2)+'%';
  tokens['--theme-chroma'] = String(s/50);
  const css = (hue: string, factor: number, l: number) => `hsl(${hue} calc(var(--saturation) * ${factor}) ${l}%)`;
  // Bounds cover the five background gradients and blurred atmosphere. Audit
  // also samples actual browser pixels (including backdrop filters and sugar).
  const page = dark ? [themeRgb(h,s*.94,10),themeRgb(h,s*.8,22)] : [themeRgb(h,s*.94,90),themeRgb(h,s*.24,99)];
  const surfaces = [...page, themeRgb(h,s*(dark?.24:.6),dark?18:99)];
  const inkS = dark?.36:.28, mutedS = dark?.26:.20, accentS = dark?.8:.64;
  tokens['--ink'] = css('var(--hue)',inkS,readable(h,s*inkS,dark?89:25,surfaces));
  tokens['--muted'] = css('var(--hue)',mutedS,readable(h,s*mutedS,dark?67:40,surfaces));
  tokens['--accent'] = css('var(--hue)',accentS,readable(h,s*accentS,dark?73:43,surfaces));
  tokens['--danger-text'] = css('var(--danger-hue)',1.68,readable(4,s*1.68,dark?76:38,surfaces));
  for (const [name, cap] of Object.entries({display:.52,content:.88,nav:.95,modal:.97,toast:.95,sheet:.96})) {
    const overlay = name==='modal' || name==='toast';
    const a = overlay ? (dark ? (name==='toast'?.96:.98) : (name==='toast'?.92:.94)) : cap*g;
    tokens[name==='content'?'--glass-a':`--glass-a-${name}`] = String(a);
    // Match light glass's 3% backdrop headroom before composing its fill.
    const backdropBrightness = dark || overlay ? 1 : .97;
    const backgrounds = page.flatMap(bg => (dark && !overlay ? [.12,.30] : [.9,1.02]).map(mult => mix(themeRgb(h,s*.42,dark?(overlay?16:99):fill-2),bg.map(v=>v*backdropBrightness) as RGB,a*mult)));
    // Select by composited luminance, never by an alpha threshold.
    for (const [kind,factor,start] of [['ink',inkS,dark?89:25],['muted',mutedS,dark?67:40],['accent',accentS,dark?73:43]] as const)
      tokens[`--${name}-${kind}`] = css('var(--hue)',factor,readable(h,s*factor,start,backgrounds));
    tokens[`--${name}-text-shadow`] = 'none';
    tokens[`--${name}-danger-text`] = css('var(--danger-hue)',1.68,readable(4,s*1.68,dark?76:38,backgrounds));
    let secondaryLit = 91;
    const secondaryBackgrounds = () => backgrounds.map(bg => mix([255,255,255],mix(themeRgb(h,s*1.24,secondaryLit),bg,.26*g),.08));
    if(dark) while(secondaryLit>0 && Math.min(...secondaryBackgrounds().map(bg=>themeContrast([255,255,255],bg)))<4.7) secondaryLit-=.25;
    tokens[`--${name}-button-lit`] = secondaryLit+'%';
    tokens[`--${name}-button-ink`] = css('var(--hue)',inkS,readable(h,s*inkS,dark?100:25,secondaryBackgrounds()));
  }
  function button(hue: number, factor: number, alpha: number, preferred: number) {
    let lit = preferred;
    // Include the inset sugar contribution at the text centre and the lightest
    // possible underlying panel. This also covers hover/active's lower alpha.
    while (lit > 0 && themeContrast([255,255,255],mix([255,255,255],mix(themeRgb(hue,s*factor,lit),[255,255,255],alpha),dark?.09:.16)) < 4.7) lit -= .25;
    return Math.max(0,lit);
  }
  // Primary sugar is an edge highlight, not a uniform white veil. Evaluate
  // each actual state with its own alpha/lightness pair, retaining modest
  // headroom at the text centre instead of darkening all states for hover.
  let primaryLit = dark ? 42 : 44;
  const primaryAlpha = .70 + .30 * g;
  const primaryStates = [[0, primaryAlpha + (dark ? .08 : .12)], [-3, primaryAlpha + .03], [-6, primaryAlpha + .08]];
  while (primaryLit > 0 && Math.min(...primaryStates.map(([delta, alpha]) =>
    themeContrast([255,255,255], mix([255,255,255], mix(themeRgb(h,s*(dark?.82:1.06),Math.max(0,primaryLit+delta)),[255,255,255],alpha),.08))
  )) < 4.7) primaryLit -= .25;
  tokens['--btn-lit'] = Math.max(0,primaryLit)+'%';
  tokens['--danger-lit'] = button(4,1.30,.88+.12*g-.05,dark?36:38)+'%';
  tokens['--danger'] = css('var(--danger-hue)',1.64,button(4,1.64,.82+.18*g,44));
  return tokens;
}

export function applyPlatformTheme(root: HTMLElement, preferences: Parameters<typeof platformTheme>[0]) {
  for (const [name,value] of Object.entries(platformTheme(preferences))) root.style.setProperty(name,value);
  for(const mode of ['light','dark']) {
    const palette=platformTheme({...preferences,mode});
    for(const name of ['ink','muted','accent','danger-text']) root.style.setProperty(`--scene-${mode}-${name}`,palette['--'+name]);
  }
}
