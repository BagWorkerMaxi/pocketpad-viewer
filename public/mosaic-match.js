// Photo mosaic: colour helpers and the backdrop colours a sprite can sit on. Shared by the page and the worker. No DOM.
export const T = 32;

const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
const fi = (t) => (t * t * t > 216 / 24389 ? t * t * t : (116 * t - 16) / (24389 / 27));
const lin = (u) => { u /= 255; return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); };
const enc = (u) => { u = u <= 0.0031308 ? 12.92 * u : 1.055 * Math.pow(u, 1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(u * 255))); };
export function rgb2lab(r, g, b, o = [0, 0, 0]) {
  const R = lin(r), G = lin(g), B = lin(b);
  const x = f((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047), y = f(0.2126729 * R + 0.7151522 * G + 0.072175 * B), z = f((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  o[0] = 116 * y - 16; o[1] = 500 * (x - y); o[2] = 200 * (y - z); return o;
}
export function lab2rgb(L, a, b, o = [0, 0, 0]) {
  const y = (L + 16) / 116, x = y + a / 500, z = y - b / 200;
  const X = fi(x) * 0.95047, Y = fi(y), Z = fi(z) * 1.08883;
  o[0] = enc(3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z); o[1] = enc(-0.969266 * X + 1.8760108 * Y + 0.041556 * Z); o[2] = enc(0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z); return o;
}

// Backdrops a sprite can sit on. "Colour" gives a warm grey ramp plus muted hues, so any picture's tones and colours are reachable
// while the Pocket itself still carries the likeness.
export function plateSet() {
  const out = [];
  for (const L of [2, 14, 28, 44, 60, 76, 88, 95]) out.push(lab2rgb(L, 2, L < 20 ? 6 : 7));
  for (const L of [34, 56, 76]) for (let h = 0; h < 360; h += 30) { const t = h * Math.PI / 180; out.push(lab2rgb(L, 30 * Math.cos(t), 30 * Math.sin(t))); }
  return out;
}
