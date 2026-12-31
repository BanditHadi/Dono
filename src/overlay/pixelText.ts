// Pixel-perfect label rendering.

const GLYPHS: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  $: ['00100', '01111', '10100', '01110', '00101', '11110', '00100'],
  ',': ['00', '00', '00', '00', '00', '01', '10'],
  '.': ['0', '0', '0', '0', '0', '0', '1'],
  ' ': ['000', '000', '000', '000', '000', '000', '000'],
};

interface Mask {
  w: number;
  h: number;
  m: Uint8Array;
}

export const LABEL_PIX = 1;
export const LABEL_SHRINK = 1.5;

export function formatAmount(n: number): string {
  return `${Math.round(n).toLocaleString('en-US')} T`;
}

function bitmapText(text: string): Mask {
  const chars = [...text].map((c) => GLYPHS[c] ?? GLYPHS[' ']);
  const w = chars.reduce((s, g) => s + g[0].length + 1, -1);
  const h = 7;
  const m = new Uint8Array(Math.max(1, w) * h);
  let ox = 0;
  for (const g of chars) {
    for (let y = 0; y < h; y++) for (let x = 0; x < g[0].length; x++) if (g[y][x] === '1') m[y * w + ox + x] = 1;
    ox += g[0].length + 1;
  }
  return { w: Math.max(1, w), h, m };
}

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

export let NAME_FONT_PX = 12;

/**
 * Sets the pixel size used when rasterising names.
 * Also clears the label cache so cached labels rendered with the old
 * size are never reused (this is the fix for the "name does not resize"
 * bug when fontPx is changed at runtime).
 */
export function setNameFontPx(px: number) {
  const next = Number.isFinite(px) && px > 0 ? px : 12;
  if (next === NAME_FONT_PX) return;
  NAME_FONT_PX = next;
  clearLabelCache();
}

function rasterName(text: string): Mask {
  const px = NAME_FONT_PX;
  const font = `700 ${px}px Vazirmatn, Tahoma, sans-serif`;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  ctx.font = font;
  const tw = Math.ceil(ctx.measureText(text).width) + 8;
  c.width = tw;
  c.height = Math.ceil(px * 2.2);
  ctx.font = font;
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'alphabetic';
  ctx.direction = RTL.test(text) ? 'rtl' : 'ltr';
  ctx.textAlign = 'left';
  ctx.fillText(text, 4, Math.round(px * 1.45));
  const img = ctx.getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  const full = new Uint8Array(c.width * c.height);
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) {
      if (img[(y * c.width + x) * 4 + 3] > 118) {
        full[y * c.width + x] = 1;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  if (x1 < 0) return { w: 1, h: 1, m: new Uint8Array(1) };
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m[y * w + x] = full[(y0 + y) * c.width + x0 + x];
  return { w, h, m };
}

function truncate(name: string, max = 18) {
  const arr = [...name.trim()];
  return arr.length > max ? arr.slice(0, max - 1).join('') + '…' : arr.join('');
}

const labelCache = new Map<string, HTMLCanvasElement>();
export function clearLabelCache() {
  labelCache.clear();
}

const FILL: [number, number, number, number] = [0, 0, 0, Math.round(255 * 0.7)];
const BORDER: [number, number, number, number] = [255, 212, 0, 255];
const NAME_C: [number, number, number, number] = [255, 255, 255, 255];
const AMT_C: [number, number, number, number] = [255, 212, 0, 255];
const SHADOW: [number, number, number, number] = [20, 10, 30, 255];

export function renderLabel(name: string, amount: number): HTMLCanvasElement {
  // NOTE: NAME_FONT_PX is part of the cache key so that changing the font
  // size never reuses a label rendered with a different size.
  const key = `${name}|${amount}|${NAME_FONT_PX}`;
  const hit = labelCache.get(key);
  if (hit) return hit;
  const nm = rasterName(truncate(name || 'ناشناس'));
  const am = bitmapText(formatAmount(amount));
  const padX = 4;
  const padY = 3;
  const gap = 3;
  const innerW = Math.max(nm.w, am.w);
  const W = innerW + padX * 2 + 2;
  const boxH = 1 + padY + nm.h + gap + am.h + padY + 1;
  const H = boxH + 2;
  const cv = document.createElement('canvas');
  cv.width = W * LABEL_PIX;
  cv.height = H * LABEL_PIX;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(cv.width, cv.height);
  const d = img.data;
  const put = (x: number, y: number, c: [number, number, number, number]) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    for (let py = 0; py < LABEL_PIX; py++)
      for (let px = 0; px < LABEL_PIX; px++) {
        const k = ((y * LABEL_PIX + py) * cv.width + (x * LABEL_PIX + px)) * 4;
        d[k] = c[0];
        d[k + 1] = c[1];
        d[k + 2] = c[2];
        d[k + 3] = c[3];
      }
  };
  for (let y = 0; y < boxH; y++)
    for (let x = 0; x < W; x++) {
      const corner = (x === 0 || x === W - 1) && (y === 0 || y === boxH - 1);
      if (corner) continue;
      const edge = x === 0 || x === W - 1 || y === 0 || y === boxH - 1;
      put(x, y, edge ? BORDER : FILL);
    }
  put(1, 1, BORDER);
  put(W - 2, 1, BORDER);
  put(1, boxH - 2, BORDER);
  put(W - 2, boxH - 2, BORDER);
  const cx = Math.floor(W / 2);
  put(cx, boxH - 1, FILL);
  put(cx - 1, boxH - 1, FILL);
  put(cx + 1, boxH - 1, FILL);
  put(cx - 2, boxH - 1, BORDER);
  put(cx + 2, boxH - 1, BORDER);
  put(cx - 1, boxH, BORDER);
  put(cx, boxH, FILL);
  put(cx + 1, boxH, BORDER);
  put(cx, boxH + 1, BORDER);
  const blit = (mk: Mask, ox: number, oy: number, col: [number, number, number, number]) => {
    for (let y = 0; y < mk.h; y++)
      for (let x = 0; x < mk.w; x++) if (mk.m[y * mk.w + x]) put(ox + x + 1, oy + y + 1, SHADOW);
    for (let y = 0; y < mk.h; y++) for (let x = 0; x < mk.w; x++) if (mk.m[y * mk.w + x]) put(ox + x, oy + y, col);
  };
  blit(nm, 1 + padX + Math.floor((innerW - nm.w) / 2), 1 + padY, NAME_C);
  blit(am, 1 + padX + Math.floor((innerW - am.w) / 2), 1 + padY + nm.h + gap, AMT_C);
  ctx.putImageData(img, 0, 0);
  labelCache.set(key, cv);
  return cv;
}

export async function ensureFonts(): Promise<void> {
  try {
    await Promise.race([
      Promise.all([
        document.fonts.load(`700 ${NAME_FONT_PX}px Vazirmatn`, 'سلام دنیا'),
        document.fonts.load(`700 ${NAME_FONT_PX}px Vazirmatn`, 'Hello'),
      ]),
      new Promise((r) => setTimeout(r, 2500)),
    ]);
  } catch {
    /* ignore */
  }
}

/** Small pixel badge with a dark box + yellow border (used for demo warnings). */
export function renderBadge(text: string): HTMLCanvasElement {
  const nm = rasterName(text);
  const W = nm.w + 10;
  const H = nm.h + 8;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = 'rgba(0,0,0,0.7)';
  ctx.fillRect(1, 0, W - 2, H);
  ctx.fillRect(0, 1, W, H - 2);
  ctx.fillStyle = '#FFD400';
  ctx.fillRect(1, 0, W - 2, 1);
  ctx.fillRect(1, H - 1, W - 2, 1);
  ctx.fillRect(0, 1, 1, H - 2);
  ctx.fillRect(W - 1, 1, 1, H - 2);
  const img = ctx.getImageData(0, 0, W, H);
  for (let y = 0; y < nm.h; y++)
    for (let x = 0; x < nm.w; x++)
      if (nm.m[y * nm.w + x]) {
        const k = ((y + 4) * W + x + 5) * 4;
        img.data[k] = img.data[k + 1] = img.data[k + 2] = img.data[k + 3] = 255;
      }
  ctx.putImageData(img, 0, 0);
  return cv;
}

/** Text-only "NEW KING" style label: no box, no border, just colored text with a dark shadow. */
export function renderTextOnly(text: string, color = '#FFD400', shadow = '#16111d'): HTMLCanvasElement {
  const nm = rasterName(text);
  const PAD = 4;
  const W = nm.w + PAD * 2;
  const H = nm.h + PAD * 2;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = shadow;
  for (let y = 0; y < nm.h; y++)
    for (let x = 0; x < nm.w; x++)
      if (nm.m[y * nm.w + x]) ctx.fillRect(x + PAD + 2, y + PAD + 2, 1, 1);
  ctx.fillStyle = color;
  for (let y = 0; y < nm.h; y++)
    for (let x = 0; x < nm.w; x++)
      if (nm.m[y * nm.w + x]) ctx.fillRect(x + PAD, y + PAD, 1, 1);
  return cv;
}