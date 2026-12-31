// Procedural pixel-art character painter (pure data, no DOM).
// Every character is painted on a 24x38 grid and then auto-outlined.

export const SW = 24;
export const SH = 38;
export const FEET_ROW = 36; // outline row under the soles
export const OUTLINE = '#16111d';

export type Eyes = 'open' | 'closed' | 'dead';

export interface Pose {
  legL: number;
  legR: number;
  footL: number;
  footR: number;
  bodyDy: number;
  handL: number;
  handR: number;
  face: number; // -1 | 0 | 1 (face direction, 1 = towards walking dir)
  eyes: Eyes;
}

export interface CharDef {
  id: string;
  title: string;
  skin: string;
  body?: 'normal' | 'big';
  eyes?: { color?: string; style?: 'normal' | 'female' | 'angry' | 'glow' | 'hollow' | 'tired' };
  brows?: string | null;
  mouth?: 'neutral' | 'smile' | 'grin' | 'teeth' | 'fangs' | 'frown' | 'open' | 'none' | 'smirk' | 'lips';
  lipColor?: string;
  hair?: { style: string; color: string };
  beard?: { style: string; color: string };
  hat?: { style: string; color: string; color2?: string; color3?: string };
  glasses?: { style: string; color: string };
  mask?: { style: string; color: string; color2?: string };
  top: { style: string; color: string; color2?: string; color3?: string };
  sleeves?: 'none' | 'short' | 'long';
  sleeveColor?: string;
  gloves?: string;
  pants: { style: string; color: string; color2?: string };
  shoes: string;
  belt?: string;
  extras?: string[];
  cape?: { color: string; color2?: string };
  /** Reserved for the top donator (king); never picked for regular donations. */
  topOnly?: boolean;
}

// ---------------------------------------------------------------- colors
const cache = new Map<string, string>();
function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(r: number, g: number, b: number) {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
  );
}
function mix(c: string, t: [number, number, number], a: number) {
  const k = c + t.join(',') + a;
  const hit = cache.get(k);
  if (hit) return hit;
  const [r, g, b] = hexToRgb(c);
  const out = rgbToHex(r + (t[0] - r) * a, g + (t[1] - g) * a, b + (t[2] - b) * a);
  cache.set(k, out);
  return out;
}
/** darker, slightly blue-shifted (nicer pixel shading) */
export const dk = (c: string, a = 0.28) => mix(c, [24, 14, 44], a);
/** lighter, slightly warm */
export const lt = (c: string, a = 0.25) => mix(c, [255, 248, 225], a);

// ---------------------------------------------------------------- grid
export class Grid {
  w: number;
  h: number;
  c: (string | null)[];
  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.c = new Array(w * h).fill(null);
  }
  set(x: number, y: number, col: string | null | undefined) {
    if (!col) return;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.c[y * this.w + x] = col;
  }
  clear(x: number, y: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.c[y * this.w + x] = null;
  }
  get(x: number, y: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
    return this.c[y * this.w + x];
  }
  rect(x: number, y: number, w: number, h: number, col: string) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.set(xx, yy, col);
  }
  outlined(): Grid {
    const o = new Grid(this.w, this.h);
    o.c = this.c.slice();
    for (let y = 0; y < this.h; y++)
      for (let x = 0; x < this.w; x++) {
        if (this.get(x, y)) continue;
        if (this.get(x - 1, y) || this.get(x + 1, y) || this.get(x, y - 1) || this.get(x, y + 1))
          o.c[y * this.w + x] = OUTLINE;
      }
    return o;
  }
}

const hsh = (x: number, y: number) => ((Math.imul(x + 11, 374761393) ^ Math.imul(y + 7, 668265263)) >>> 0) % 997;

const FULL_HELMS = new Set(['robot', 'knight', 'vader', 'astronaut']);

// ---------------------------------------------------------------- poses
const base: Pose = { legL: 0, legR: 0, footL: 0, footR: 0, bodyDy: 0, handL: 0, handR: 0, face: 1, eyes: 'open' };
export const WALK: Pose[] = [
  { ...base, footL: -1, footR: 1 },
  { ...base, legL: 2, footL: 1, bodyDy: -1, handL: 1, handR: -1 },
  { ...base, footL: 1, footR: -1 },
  { ...base, legR: 2, footR: 1, bodyDy: -1, handL: -1, handR: 1 },
];
export const IDLE: Pose = { ...base, face: 0 };

export function makePose(kind: string): Pose {
  // kind: walk0..3 | idle | idleL | idleR | dead ; suffix "-c" = eyes closed
  const closed = kind.endsWith('-c');
  const k = closed ? kind.slice(0, -2) : kind;
  let p: Pose;
  if (k.startsWith('walk')) p = { ...WALK[Number(k[4]) % 4] };
  else if (k === 'idleR') p = { ...IDLE, face: 1 };
  else if (k === 'idleL') p = { ...IDLE, face: -1 };
  else if (k === 'dead') p = { ...IDLE, eyes: 'dead' };
  else p = { ...IDLE };
  if (closed) p.eyes = 'closed';
  return p;
}

// ---------------------------------------------------------------- painter
export function paintCharacter(d: CharDef, p: Pose): Grid {
  const g = new Grid(SW, SH);
  const B = p.bodyDy;
  const fx = p.face;
  const big = d.body === 'big';
  const tx0 = big ? 6 : 7;
  const tx1 = big ? 17 : 16;
  const aL = big ? 3 : 4;
  const aR = big ? 19 : 18;
  const skin = d.skin;
  const skinD = dk(skin, 0.22);
  const skinL = lt(skin, 0.22);
  const ex = new Set(d.extras ?? []);
  const hat = d.hat?.style ?? '';
  const helm = FULL_HELMS.has(hat);
  const hairStyle = helm || hat === 'ninja' ? '' : d.hair?.style ?? '';
  const hairC = d.hair?.color ?? '#2a2030';
  const hairD = dk(hairC, 0.3);
  const hairL = lt(hairC, 0.22);
  const P = (x: number, y: number, c: string | null | undefined) => g.set(x, y + B, c);
  const R = (x: number, y: number, w: number, h: number, c: string) => g.rect(x, y + B, w, h, c);

  // ============ BACK LAYER ============
  if (d.cape) {
    const c = d.cape.color;
    for (let y = 17; y <= 32; y++) {
      const s = Math.floor((y - 17) / 5);
      const x0 = tx0 - 1 - s;
      const x1 = tx1 + 1 + s;
      for (let x = x0; x <= x1; x++) {
        if (y === 32 && (x + (p.legL ? 1 : 0)) % 3 === 0) continue;
        P(x, y, x >= x1 - 1 ? dk(c, 0.3) : x === x0 ? lt(c, 0.15) : c);
      }
    }
  }
  if (ex.has('tail')) {
    const tc = dk(skin, 0.15);
    for (const [x, y] of [[17, 25], [18, 25], [19, 24], [20, 23], [20, 22], [20, 21], [21, 20], [21, 19]]) P(x, y, tc);
    for (const [x, y] of [[20, 18], [21, 18], [22, 18], [21, 17]]) P(x, y, dk(skin, 0.35));
  }
  if (ex.has('sword')) {
    for (let i = 0; i <= 13; i++) {
      const x = 17 - i;
      const y = 28 - i;
      if (i < 10) P(x, y, i % 3 === 0 ? '#eef2ff' : '#b8c0d4');
      else P(x, y, i % 2 ? '#7a3a20' : '#5a2a18');
    }
    P(6, 18, '#d8b040');
    P(8, 16, '#d8b040');
  }
  if (ex.has('wings')) {
    const wc = '#e8ecf8';
    for (let y = 17; y <= 25; y++) {
      const s = Math.max(0, 4 - Math.abs(y - 20));
      for (let i = 0; i <= s; i++) {
        P(aL - 1 - i, y, i === s ? dk(wc, 0.2) : wc);
        P(aR + 2 + i, y, i === s ? dk(wc, 0.2) : wc);
      }
    }
  }
  // back hair
  if (hairStyle === 'long' || hairStyle === 'wavy') {
    R(6, 6, 12, 13, hairC);
    for (let y = 8; y <= 18; y += 2) {
      P(6, y, hairD);
      P(17, y + 1, hairD);
    }
    if (hairStyle === 'wavy') for (let x = 6; x <= 17; x += 2) P(x, 19, hairC);
  } else if (hairStyle === 'bob') {
    R(6, 5, 12, 11, hairC);
    R(6, 15, 12, 1, hairD);
  } else if (hairStyle === 'afro') {
    for (let y = 0; y <= 12; y++) {
      const half = Math.round(Math.sqrt(Math.max(0, 1 - ((y - 6) / 6.6) ** 2)) * 8);
      for (let x = 12 - half; x < 12 + half; x++) P(x, y, (hsh(x, y) % 5 === 0) ? hairD : (hsh(x, y) % 7 === 0 ? hairL : hairC));
    }
  } else if (hairStyle === 'ponytail') {
    R(17, 6, 2, 7, hairC);
    P(18, 13, hairC);
    P(18, 14, hairD);
    P(17, 7, hairL);
  } else if (hairStyle === 'pigtails') {
    R(4, 8, 2, 6, hairC);
    R(18, 8, 2, 6, hairC);
    P(4, 8, '#e8406a');
    P(5, 8, '#e8406a');
    P(18, 8, '#e8406a');
    P(19, 8, '#e8406a');
    P(5, 13, hairD);
    P(19, 13, hairD);
  } else if (hairStyle === 'dreads') {
    for (let x = 6; x <= 17; x++) {
      if (x > 7 && x < 16) continue;
      const len = 15 + ((x * 3) % 3);
      for (let y = 6; y <= len; y++) P(x, y, (y + x) % 3 === 0 ? hairD : hairC);
    }
  }
  if (hat === 'hood') {
    const c = d.hat!.color;
    R(6, 3, 12, 15, dk(c, 0.15));
    R(5, 6, 14, 11, dk(c, 0.15));
  }

  // ============ LEGS ============
  const ps = d.pants.style;
  const pc = d.pants.color;
  const pc2 = d.pants.color2 ?? dk(pc, 0.3);
  const legPix = (x: number, y: number, lx: number) => {
    let c = pc;
    if (ps === 'shorts' && y >= 30) c = skin;
    if (ps === 'bare' || ps === 'skirt') c = ps === 'skirt' ? d.pants.color2 ?? skin : skin;
    if (ps === 'camo') {
      const v = hsh(x >> 1, y >> 1) % 5;
      c = v === 0 ? dk(pc, 0.35) : v === 1 ? lt(pc, 0.2) : pc;
    }
    if (ps === 'striped' && (x === lx || x === lx + 3) && ((lx === 7 && x === lx) || (lx === 13 && x === lx + 3))) c = pc2;
    if (ps === 'torn' && y === 30 && (x === lx + 1 || x === lx + 2)) c = skin;
    if (ps === 'armor' && (y === 29 || y === 30)) c = y === 29 ? lt(pc, 0.3) : dk(pc, 0.2);
    if (ps === 'wrap' && (x + y * 2) % 5 === 0) c = dk(pc, 0.22);
    if (x === lx + 3) c = dk(c, 0.18);
    return c;
  };
  for (const side of [0, 1]) {
    const lift = side ? p.legR : p.legL;
    const fs = side ? p.footR : p.footL;
    const lx = side ? 13 : 7;
    const bottom = 33 - lift;
    if (ps === 'bones') {
      for (let y = 27; y <= bottom; y++) {
        P0(g, lx + 1, y, pc);
        P0(g, lx + 2, y, dk(pc, 0.15));
      }
      P0(g, lx, 30 - lift, pc);
      P0(g, lx + 3, 30 - lift, dk(pc, 0.15));
    } else {
      for (let y = 26; y <= bottom; y++) for (let x = lx; x < lx + 4; x++) g.set(x, y, legPix(x, y, lx));
    }
    const sc = d.shoes;
    const sx = (side ? 13 : 6) + fs;
    if (ex.has('boots')) {
      g.rect(lx, bottom - 1, 4, 2, sc);
      g.set(lx + 3, bottom - 1, dk(sc, 0.2));
      g.set(lx + 3, bottom, dk(sc, 0.2));
      g.rect(lx, bottom - 1, 4, 1, lt(sc, 0.15));
    }
    g.rect(sx, bottom + 1, 5, 1, sc);
    g.rect(sx, bottom + 2, 5, 1, dk(sc, 0.38));
    g.set(sx + 1, bottom + 1, lt(sc, 0.3));
  }
  if (ps !== 'bones') {
    const cc = ps === 'bare' ? pc2 : ps === 'skirt' ? pc : ps === 'camo' ? pc : pc;
    g.rect(7, 26, 10, 2, cc);
    g.set(16, 26, dk(cc, 0.18));
    g.set(16, 27, dk(cc, 0.18));
    if (ps === 'striped') {
      g.set(7, 26, pc2);
      g.set(7, 27, pc2);
    }
  } else {
    g.rect(8, 26, 8, 1, pc);
  }
  if (ps === 'skirt') {
    for (let y = 26; y <= 29; y++)
      for (let x = 6; x <= 17; x++) g.set(x, y, x === 17 ? dk(pc, 0.25) : (x + (y === 29 ? 0 : 1)) % 3 === 0 ? dk(pc, 0.15) : pc);
    g.rect(6, 29, 12, 1, dk(pc, 0.12));
  }
  if (ps === 'robe') {
    const sway = p.legL ? -1 : p.legR ? 1 : 0;
    for (let y = 26; y <= 33; y++) {
      const off = y >= 31 ? sway : 0;
      for (let x = 6 + off; x <= 17 + off; x++) {
        let c = pc;
        if (x === 17 + off) c = dk(pc, 0.3);
        else if (x === 9 + off || x === 14 + off) c = dk(pc, 0.15);
        if (y === 33) c = d.pants.color2 ?? dk(pc, 0.3);
        g.set(x, y, c);
      }
    }
  }

  // ============ TORSO ============
  const t = d.top;
  const tc = t.color;
  const tc2 = t.color2 ?? lt(tc, 0.3);
  const tc3 = t.color3 ?? '#e0b040';
  const ts = t.style;
  const sleeves = d.sleeves ?? 'short';
  const sleeveC = d.sleeveColor ?? (ts === 'overalls' || ts === 'apron' ? tc2 : tc);
  const armTop = sleeves === 'none' ? skin : sleeveC;
  const waist = d.belt ?? (ps === 'robe' ? pc : ps === 'bare' ? pc2 : pc);
  const coat = ts === 'labcoat' || ts === 'trench';
  const y0 = 17;
  for (let ry = 0; ry <= (coat ? 12 : 9); ry++) {
    for (let x = tx0; x <= tx1; x++) {
      const ax = x - tx0;
      const cxl = x === 11 || x === 12;
      let c: string | null = tc;
      switch (ts) {
        case 'shirt':
          if ((ry === 0 && x >= 10 && x <= 13) || (ry === 1 && cxl)) c = skin;
          if (ry === 5 && (x === 9 || x === 14)) c = dk(tc, 0.15);
          break;
        case 'tank':
          if (ry === 0) c = ax === 1 || ax === 2 || x === tx1 - 1 || x === tx1 - 2 ? tc : skin;
          if ((ry === 1 && x >= 10 && x <= 13) || (ry === 2 && cxl)) c = skin;
          break;
        case 'shirtless':
          c = skin;
          if (ry === 3 && ((x >= tx0 + 1 && x <= 10) || (x >= 13 && x <= tx1 - 1))) c = skinD;
          if (ry === 1 && (x === tx0 + 1 || x === 13)) c = skinL;
          if ((ry === 5 || ry === 7) && (x === 10 || x === 13)) c = skinD;
          if (ry === 6 && cxl && x === 11) c = skinD;
          break;
        case 'vest':
        case 'jacket':
        case 'leather': {
          const inner = t.color2 ?? skin;
          if ((ry <= 1 && x >= 10 && x <= 13) || cxl) c = inner;
          if (ts !== 'vest' && ry <= 3 && (x === 10 || x === 13)) c = dk(tc, 0.3);
          if (ts === 'vest' && ry === 2 && (x === tx0 + 1 || x === tx1 - 1)) c = lt(tc, 0.4);
          if (ts === 'leather' && ry > 1 && x === 12) c = '#c8ccd8';
          if (ts === 'leather' && ry === 4 && (x === tx0 + 1 || x === tx1 - 2)) c = lt(tc, 0.35);
          break;
        }
        case 'suit':
          if ((ry <= 2 && x >= 10 && x <= 13) || (ry <= 6 && cxl)) c = tc2;
          if (ry >= 1 && ry <= 6 && cxl) c = tc3;
          if (ry === 6 && x === 12) c = tc2;
          if (ry <= 3 && (x === 9 || x === 14)) c = dk(tc, 0.3);
          if (ry === 7 && x === 12) c = lt(tc, 0.35);
          break;
        case 'uniform':
          if (ry === 0 && x >= 10 && x <= 13) c = tc2;
          if (x === 12 && (ry === 2 || ry === 4 || ry === 6)) c = tc3;
          if (ex.has('sash') && ax === ry) c = tc3;
          if (!ex.has('sash') && ry === 2 && x === tx0 + 2) c = tc3;
          break;
        case 'armor':
          if (ry === 3 || ry === 6) c = dk(tc, 0.3);
          if (ry <= 2 && cxl) c = lt(tc, 0.35);
          if (ry === 1 && (x === tx0 + 1 || x === tx1 - 1)) c = lt(tc, 0.5);
          if (ry > 6 && x % 2 === 0) c = dk(tc, 0.12);
          break;
        case 'robe':
        case 'cloak':
          if (cxl) c = ts === 'robe' ? tc2 : dk(tc, 0.2);
          if (ry === 0 && (x === 10 || x === 13)) c = tc2;
          if (ts === 'robe' && ry === 6) c = tc3;
          if (ts === 'cloak' && ry >= 2 && ry <= 4 && x >= 9 && x <= 13) {
            c = '#6a6a7a';
            if (ry === 3) c = x === 10 ? '#ff4040' : x === 11 ? '#40ff70' : x === 12 ? '#4090ff' : '#4a4a58';
          }
          break;
        case 'crop':
          if (ry === 0 && x >= 10 && x <= 13) c = skin;
          if (ry >= 5) c = skin;
          if (ry === 7 && x === 12) c = skinD;
          if (ry === 4) c = dk(tc, 0.12);
          break;
        case 'swim':
          if (ry <= 1) c = ax === 2 || x === tx1 - 2 ? tc : skin;
          if (ry === 2 && x >= 10 && x <= 13) c = skin;
          if (ry === 3 && (x === tx0 + 1 || x === 13)) c = lt(tc, 0.3);
          break;
        case 'hoodie':
          if (ry === 0 && x >= 9 && x <= 14) c = dk(tc, 0.25);
          if (ry >= 1 && ry <= 3 && (x === 10 || x === 13)) c = tc2;
          if (ry === 6 && x >= 9 && x <= 14) c = dk(tc, 0.25);
          if (ry === 7 && (x === 9 || x === 14)) c = dk(tc, 0.25);
          break;
        case 'camo': {
          const v = hsh(ax >> 1, ry >> 1) % 5;
          c = v === 0 ? dk(tc, 0.35) : v === 1 ? lt(tc, 0.2) : tc;
          if (ry === 0 && x >= 10 && x <= 13) c = dk(tc, 0.3);
          break;
        }
        case 'striped':
          c = ry % 2 === 0 ? tc : tc2;
          if (ry === 0 && x >= 10 && x <= 13) c = skin;
          break;
        case 'tattered':
          if ((ry <= 1 && x >= 10 && x <= 13) || cxl) c = tc2;
          if (ry >= 3 && ry <= 4 && ax >= 1 && ax <= 2) c = lt(tc, 0.25);
          if (ry === 4 && x === tx0 + 1) c = '#2a1a1a';
          if (ry === 8 && x % 3 === 0) c = dk(tc, 0.35);
          if (ry === 6 && x === tx1 - 2) c = dk(tc, 0.4);
          break;
        case 'labcoat':
        case 'trench':
          if (ry <= 3 && x >= 10 && x <= 13) c = tc2;
          if (ry >= 1 && ry <= 4 && cxl && ts === 'labcoat') c = tc3;
          if (ry > 3 && cxl) c = ry > 9 ? null : dk(tc, 0.2);
          if (ry <= 4 && (x === 9 || x === 14)) c = dk(tc, 0.25);
          if (ry === 4 && x >= tx1 - 3 && x <= tx1 - 1) c = dk(tc, 0.2);
          if (ts === 'labcoat' && ry === 3 && x === tx1 - 2) c = '#3a6ad8';
          if (ts === 'trench' && ry === 7) c = dk(tc, 0.35);
          break;
        case 'overalls':
          if (ry <= 2) c = ax === 1 || ax === 2 || x === tx1 - 1 || x === tx1 - 2 ? tc : tc2;
          if (ry === 0 && x >= 10 && x <= 13) c = skin;
          if (ry === 3 && (ax === 1 || x === tx1 - 1)) c = tc3;
          if ((ry === 4 || ry === 5) && x >= 10 && x <= 13) c = lt(tc, 0.18);
          break;
        case 'apron':
          c = tc2;
          if (ry >= 2 && x >= tx0 + 1 && x <= tx1 - 1) c = tc;
          if (ry <= 1 && (x === 10 || x === 13)) c = tc;
          if (ry === 0 && cxl) c = skin;
          if (ry === 6 && x >= 10 && x <= 13) c = dk(tc, 0.15);
          break;
        case 'kimono': {
          const dd = Math.abs(x - 11.5) - 0.5;
          if (ry <= 5 && dd === 5 - ry) c = tc2;
          if (ry <= 5 && dd < 5 - ry && ry < 3) c = skin;
          if (ry === 6 || ry === 7) c = tc3;
          break;
        }
        case 'space':
          if (ry >= 2 && ry <= 4 && x >= 10 && x <= 13) c = tc2;
          if (ry === 3 && (x === 10 || x === 12)) c = tc3;
          if (ry === 3 && x === 11) c = '#50e070';
          if (ry === 0 && x >= 10 && x <= 13) c = dk(tc, 0.2);
          break;
        case 'ribs':
          c = '#2b2333';
          if (cxl) c = tc;
          if ((ry === 1 || ry === 3 || ry === 5) && ax >= 1 && x <= tx1 - 1) c = tc;
          if (ry >= 7) c = cxl ? tc : '#2b2333';
          if (ry === 8) c = x >= 9 && x <= 14 ? tc : null;
          if (ry === 9) c = x >= 8 && x <= 15 ? dk(tc, 0.1) : null;
          break;
        case 'wrap':
          c = (x + ry * 2) % 5 === 0 ? dk(tc, 0.22) : (x + ry * 2) % 5 === 2 ? lt(tc, 0.2) : tc;
          break;
        case 'hero':
          if ((ry === 1 || ry === 4) && cxl) c = tc2;
          if ((ry === 2 || ry === 3) && x >= 10 && x <= 13) c = tc2;
          if ((ry === 2 || ry === 3) && cxl) c = tc3;
          break;
        case 'jersey':
          if (ry === 0 && x >= 10 && x <= 13) c = tc2;
          if (ry === 2 && x >= 10 && x <= 13) c = tc2;
          if ((ry === 3 && x === 13) || (ry === 4 && x === 12) || (ry === 5 && x === 12) || (ry === 6 && x === 11)) c = tc2;
          break;
        case 'sweater':
          if (ry === 0 && x >= 10 && x <= 13) c = dk(tc, 0.2);
          if (ry === 3) c = (x % 2 === 0) ? tc2 : tc;
          if (ry === 2 || ry === 4) c = (x % 2 === 1) ? tc2 : tc;
          break;
        case 'tunic':
          if (ry === 0 && x >= 10 && x <= 13) c = tc2;
          if (ry === 1 && cxl) c = tc2;
          if (ry >= 8 && x % 2 === 0) c = dk(tc, 0.15);
          break;
      }
      if (c === null) continue;
      if (ry === 9 && !coat && !['ribs', 'robe', 'cloak', 'kimono', 'swim', 'wrap'].includes(ts)) c = waist;
      if (ry === 9 && (ts === 'robe' || ts === 'cloak') && d.belt) c = d.belt;
      if (x === tx1 && c !== skin) c = dk(c, 0.2);
      else if (x === tx1) c = skinD;
      if (ry === 8 && !['ribs', 'shirtless', 'crop'].includes(ts) && x !== tx1) c = dk(c, 0.1);
      P(x, y0 + ry, c);
    }
  }
  if (d.belt && !['robe', 'cloak', 'kimono'].includes(ts)) {
    P(11, 26, '#e8c050');
    P(12, 26, '#b08a30');
  }
  // shoulders connectors
  for (let ry = 0; ry <= 1; ry++) {
    P(tx0 - 1, y0 + ry, armTop);
    P(tx1 + 1, y0 + ry, dk(armTop, 0.1));
  }

  // ============ ARMS ============
  const handC = d.gloves ?? skin;
  for (const side of [0, 1]) {
    const ax = side ? aR : aL;
    const hd = side ? p.handR : p.handL;
    const end = 24 + hd;
    for (let y = y0; y <= end; y++) {
      for (let x = ax; x <= ax + 1; x++) {
        if (y === y0 && ((side === 0 && x === ax) || (side === 1 && x === ax + 1))) continue;
        let c = skin;
        if (sleeves === 'long') c = sleeveC;
        else if (sleeves === 'short' && y <= y0 + 2) c = sleeveC;
        if (ts === 'ribs' || ex.has('thinArms')) c = x === ax + (side ? 0 : 1) ? skin : '';
        if (ts === 'wrap' && (x + y) % 3 === 0) c = dk(skin, 0.2);
        if (ex.has('bracers') && y >= end - 2) c = '#8a5a2a';
        if (sleeves === 'long' && y === end) c = dk(c || sleeveC, 0.2);
        if (c && x === ax + 1) c = dk(c, 0.15);
        if (c && x === ax && y === y0 + 2 && sleeves === 'none' && big) c = skinL;
        if (c) P(x, y, c);
      }
    }
    if (ex.has('tattoo') && side === 0) {
      P(ax, y0 + 3, '#2a4a7a');
      P(ax + 1, y0 + 4, '#2a4a7a');
    }
    R(ax, end + 1, 2, 2, handC);
    P(ax + 1, end + 2, dk(handC, 0.22));
  }

  // ============ HEAD ============
  if (!helm || hat === 'astronaut') {
    R(10, 16, 4, 1, skinD);
  }
  if (ex.has('bolts')) {
    P(8, 16, '#9aa0ac');
    P(9, 16, '#6a7080');
    P(14, 16, '#6a7080');
    P(15, 16, '#9aa0ac');
  }
  const hy0 = 5;
  const hy1 = 15;
  if (!helm) {
    for (let y = hy0; y <= hy1; y++)
      for (let x = 7; x <= 16; x++) {
        if ((x === 7 || x === 16) && (y === hy0 || y === hy1)) continue;
        let c = skin;
        if (x === 16 || (y === hy1 && x >= 12)) c = skinD;
        P(x, y, c);
      }
    const hideEars = ['long', 'bob', 'wavy', 'afro'].includes(hairStyle) || hat === 'hood' || hat === 'ninja';
    if (!hideEars) {
      if (ex.has('elfEars')) {
        P(6, 10, skin);
        P(5, 9, skin);
        P(4, 8, skin);
        P(17, 10, skinD);
        P(18, 9, skinD);
        P(19, 8, skinD);
      }
      P(6, 10, skin);
      P(6, 11, skinD);
      P(17, 10, skinD);
      P(17, 11, dk(skin, 0.3));
    }
    if (ex.has('earrings')) {
      P(6, 12, '#f0d040');
      P(17, 12, '#f0d040');
    }

    // ---- face
    const ey = 10;
    const lx = 9 + fx;
    const rx = 13 + fx;
    const es = d.eyes?.style ?? 'normal';
    const pupil = d.eyes?.color ?? '#1d1a2b';
    const white = '#f4f1ea';
    if (p.eyes === 'dead') {
      const xc = '#2a1520';
      for (const ox of [lx - 1, rx]) {
        P(ox, ey - 1, xc);
        P(ox + 2, ey - 1, xc);
        P(ox + 1, ey, xc);
        P(ox, ey + 1, xc);
        P(ox + 2, ey + 1, xc);
      }
    } else if (p.eyes === 'closed') {
      const lc = dk(skin, 0.5);
      P(lx, ey + 1, lc);
      P(lx + 1, ey + 1, lc);
      P(rx, ey + 1, lc);
      P(rx + 1, ey + 1, lc);
    } else if (es === 'hollow') {
      R(lx, ey, 2, 2, '#14101a');
      R(rx, ey, 2, 2, '#14101a');
      if (d.eyes?.color) {
        P(lx + 1, ey, d.eyes.color);
        P(rx, ey, d.eyes.color);
      }
    } else if (es === 'glow') {
      R(lx, ey, 2, 1, pupil);
      R(rx, ey, 2, 1, pupil);
      P(lx, ey + 1, dk(pupil, 0.4));
      P(rx + 1, ey + 1, dk(pupil, 0.4));
    } else {
      // pupils & whites with gaze direction
      const lw = fx < 0 ? lx + 1 : lx;
      const lp = fx < 0 ? lx : lx + 1;
      const rp = fx > 0 ? rx + 1 : rx;
      const rw = fx > 0 ? rx : rx + 1;
      P(lw, ey, white);
      P(lw, ey + 1, white);
      P(rw, ey, white);
      P(rw, ey + 1, white);
      P(lp, ey, pupil);
      P(lp, ey + 1, dk(pupil, 0.3));
      P(rp, ey, pupil);
      P(rp, ey + 1, dk(pupil, 0.3));
      if (es === 'tired') {
        P(lx, ey, skinD);
        P(lx + 1, ey, skinD);
        P(rx, ey, skinD);
        P(rx + 1, ey, skinD);
      }
      if (es === 'female') {
        P(lx - 1, ey, '#1d1a2b');
        P(rx + 2, ey, '#1d1a2b');
      }
    }
    // brows
    const browC = d.brows === null ? null : d.brows ?? (d.hair ? hairD : dk(skin, 0.45));
    if (browC && p.eyes !== 'dead') {
      if (es === 'angry') {
        P(lx, ey - 2, browC);
        P(lx + 1, ey - 1, browC);
        P(rx, ey - 1, browC);
        P(rx + 1, ey - 2, browC);
      } else if (es === 'female') {
        P(lx + 1, ey - 2, browC);
        P(rx, ey - 2, browC);
      } else {
        P(lx, ey - 1, browC);
        P(lx + 1, ey - 1, browC);
        P(rx, ey - 1, browC);
        P(rx + 1, ey - 1, browC);
      }
    }
    // nose
    if (ex.has('rednose')) {
      R(11 + fx, ey + 1, 2, 2, '#e02a2a');
      P(11 + fx, ey + 1, '#ff8080');
    } else if (es !== 'hollow') P(12 + fx, ey + 2, skinD);
    else {
      P(11 + fx, ey + 2, '#14101a');
      P(12 + fx, ey + 2, '#14101a');
    }
    if (ex.has('blush')) {
      P(lx - 1, ey + 2, '#f08a9a');
      P(rx + 2, ey + 2, '#f08a9a');
    }
    if (ex.has('freckles')) {
      P(lx, ey + 2, skinD);
      P(rx + 1, ey + 2, skinD);
    }
    // mouth
    const my = 14;
    const mx = 11 + fx;
    const mc = dk(skin, 0.6);
    switch (d.mouth ?? 'neutral') {
      case 'neutral':
        P(mx, my, mc);
        P(mx + 1, my, mc);
        break;
      case 'smile':
        P(mx - 1, my - 1, mc);
        P(mx, my, mc);
        P(mx + 1, my, mc);
        P(mx + 2, my - 1, mc);
        break;
      case 'smirk':
        P(mx, my, mc);
        P(mx + 1, my, mc);
        P(mx + 2, my - 1, mc);
        break;
      case 'grin':
        P(mx - 2, my - 1, mc);
        P(mx + 3, my - 1, mc);
        R(mx - 1, my, 4, 1, '#ffffff');
        P(mx - 1, my, '#e8e0e0');
        break;
      case 'teeth':
        R(mx - 1, my - 1, 4, 1, mc);
        for (let i = 0; i < 4; i++) P(mx - 1 + i, my, i % 2 ? mc : '#f0ecd8');
        break;
      case 'fangs':
        R(mx - 1, my, 4, 1, mc);
        P(mx - 1, my + 1, '#ffffff');
        P(mx + 2, my + 1, '#ffffff');
        break;
      case 'frown':
        P(mx - 1, my, mc);
        P(mx, my - 1, mc);
        P(mx + 1, my - 1, mc);
        P(mx + 2, my, mc);
        break;
      case 'open':
        P(mx, my - 1, mc);
        P(mx + 1, my - 1, mc);
        P(mx, my, '#a03040');
        P(mx + 1, my, '#a03040');
        break;
      case 'lips':
        P(mx, my, d.lipColor ?? '#c8406a');
        P(mx + 1, my, dk(d.lipColor ?? '#c8406a', 0.2));
        break;
    }

    // ---- beard
    if (d.beard) {
      const bc = d.beard.color;
      const bd = dk(bc, 0.28);
      const bl = lt(bc, 0.25);
      const bs = d.beard.style;
      if (bs === 'full' || bs === 'big' || bs === 'chin') {
        if (bs !== 'chin') {
          for (let y = 10; y <= 12; y++) {
            P(7, y, bc);
            P(16, y, bd);
          }
          P(8, 12, bc);
          P(15, 12, bd);
        }
        const mrow = bs === 'chin' ? -1 : 13;
        for (let x = 7; x <= 16; x++) {
          if (mrow > 0) P(x, mrow, x === 16 ? bd : bc);
          if (!(x === mx || x === mx + 1)) P(x, 14, x === 16 ? bd : bc);
          P(x, 15, x >= 15 ? bd : bc);
        }
        R(8, 16, 8, 1, bc);
        P(15, 16, bd);
        R(9, 17, 6, 1, bc);
        P(14, 17, bd);
        if (bs === 'chin') {
          P(7, 13, bc);
          P(16, 13, bd);
        }
        if (bs === 'big') {
          R(8, 18, 8, 1, bc);
          R(9, 19, 6, 2, bc);
          R(10, 21, 4, 1, bc);
          R(11, 22, 2, 1, bc);
          P(15, 18, bd);
          P(14, 19, bd);
          P(14, 20, bd);
          P(13, 21, bd);
          P(10, 18, bl);
          P(11, 20, bl);
        }
        P(9, 15, bl);
        P(12, 16, bl);
        P(mx, 14, mc);
        P(mx + 1, 14, mc);
      } else if (bs === 'mustache') {
        R(mx - 2, 13, 6, 1, bc);
        P(mx - 2, 14, bc);
        P(mx + 3, 14, bd);
        P(mx, 13, bl);
      } else if (bs === 'goatee') {
        R(mx - 1, 13, 4, 1, bc);
        R(mx - 1, 15, 4, 1, bc);
        R(mx, 16, 2, 1, bd);
      } else if (bs === 'stubble') {
        const sc = dk(skin, 0.3);
        for (let y = 12; y <= 15; y++)
          for (let x = 7; x <= 16; x++) {
            if (y < 14 && x > 8 && x < 15) continue;
            if ((x + y) % 2 === 0 && !(y === 14 && (x === mx || x === mx + 1))) P(x, y, sc);
          }
      }
    }
  }

  // ============ HAIR FRONT ============
  if (hairStyle && hairStyle !== 'bald') {
    const H = hairC;
    const capTop = () => {
      R(8, 4, 8, 1, H);
      R(7, 5, 10, 2, H);
      P(16, 5, hairD);
      P(16, 6, hairD);
      P(9, 4, hairL);
      P(10, 5, hairL);
    };
    switch (hairStyle) {
      case 'short':
      case 'messy':
      case 'spiky':
      case 'bun':
      case 'ponytail':
      case 'pigtails':
        capTop();
        R(7, 7, 1, 2, H);
        P(16, 7, hairD);
        P(16, 8, hairD);
        P(8, 7, H);
        P(9, 7, H);
        P(10, 7, hairD);
        P(15, 7, hairD);
        if (hairStyle === 'spiky') {
          for (const [x, y] of [[8, 3], [9, 2], [9, 3], [11, 3], [12, 2], [12, 3], [14, 3], [15, 2], [15, 3], [16, 4], [7, 4]]) P(x, y, H);
          P(9, 2, hairL);
        }
        if (hairStyle === 'messy') {
          for (const [x, y] of [[7, 4], [16, 4], [8, 3], [12, 3], [14, 3], [11, 7], [13, 7]]) P(x, y, H);
        }
        if (hairStyle === 'bun') {
          R(10, 1, 4, 3, H);
          g.clear(10, 1 + B);
          g.clear(13, 1 + B);
          P(11, 1, hairL);
          P(13, 3, hairD);
        }
        break;
      case 'flat':
        R(7, 3, 10, 4, H);
        R(7, 7, 1, 2, H);
        R(16, 7, 1, 2, hairD);
        for (const x of [8, 10, 11, 13, 15]) P(x, 7, H);
        for (let x = 8; x <= 15; x += 2) P(x, 3, hairL);
        R(16, 3, 1, 4, hairD);
        break;
      case 'long':
      case 'wavy':
      case 'bob':
        capTop();
        R(7, 7, 1, hairStyle === 'bob' ? 7 : 6, H);
        R(16, 7, 1, hairStyle === 'bob' ? 7 : 6, hairD);
        if (hairStyle === 'bob') R(8, 7, 8, 1, H);
        else {
          P(8, 7, H);
          P(9, 7, H);
          P(8, 8, H);
          P(14, 7, H);
          P(15, 7, H);
          P(15, 8, hairD);
        }
        break;
      case 'mohawk':
        R(11, 0, 2, 7, H);
        R(10, 2, 1, 5, hairD);
        R(13, 2, 1, 5, hairD);
        P(11, 0, hairL);
        P(11, 1, hairL);
        for (const [x, y] of [[8, 6], [9, 5], [15, 6], [14, 5], [8, 8], [15, 8]]) P(x, y, dk(skin, 0.3));
        break;
      case 'curly':
        R(7, 3, 10, 4, H);
        for (let y = 4; y <= 9; y++) {
          P(6, y, y % 2 ? H : hairD);
          P(17, y, y % 2 ? hairD : H);
        }
        for (let x = 7; x <= 16; x++) if (x % 2 === 0) P(x, 7, H);
        for (let y = 3; y <= 6; y++) for (let x = 7; x <= 16; x++) if ((x + y) % 3 === 0) P(x, y, hairL);
        P(8, 2, H);
        P(11, 2, H);
        P(14, 2, H);
        break;
      case 'afro':
        for (let x = 7; x <= 16; x++) if (x % 2 === 1) P(x, 6, hairC);
        break;
      case 'side':
        capTop();
        R(8, 7, 5, 1, H);
        R(8, 8, 2, 1, H);
        R(7, 7, 1, 3, H);
        P(16, 7, hairD);
        P(12, 7, hairD);
        break;
      case 'slick':
        capTop();
        R(7, 7, 1, 2, H);
        P(16, 7, hairD);
        P(16, 8, hairD);
        P(9, 5, hairL);
        P(11, 5, hairL);
        P(13, 5, hairL);
        P(11, 7, H);
        P(12, 7, H);
        break;
      case 'dreads':
        capTop();
        R(7, 7, 1, 3, H);
        R(16, 7, 1, 3, hairD);
        P(8, 7, H);
        P(8, 8, hairD);
        break;
      case 'buzz':
        for (let y = 4; y <= 6; y++)
          for (let x = 7; x <= 16; x++) {
            if (y === 4 && (x < 8 || x > 15)) continue;
            P(x, y, (x + y) % 2 ? hairC : hairD);
          }
        break;
    }
  } else if (hairStyle === 'bald' && !hat) {
    P(9, 6, skinL);
    P(10, 6, skinL);
    P(9, 7, skinL);
  }

  // ============ HAT ============
  if (d.hat) {
    const c = d.hat.color;
    const c2 = d.hat.color2 ?? dk(c, 0.35);
    const c3 = d.hat.color3 ?? '#f0d040';
    const cd = dk(c, 0.3);
    const cl = lt(c, 0.3);
    switch (hat) {
      case 'cap':
        R(8, 3, 8, 1, c);
        R(7, 4, 10, 3, c);
        P(16, 4, cd);
        P(16, 5, cd);
        P(16, 6, cd);
        P(9, 4, cl);
        P(11, 5, c2);
        P(12, 5, c2);
        R(6, 7, 12, 1, cd);
        if (fx > 0) R(18, 7, 2, 1, cd);
        if (fx < 0) R(4, 7, 2, 1, cd);
        break;
      case 'cowboy':
        R(8, 1, 8, 4, c);
        g.clear(11, 1 + B);
        g.clear(12, 1 + B);
        R(8, 4, 8, 1, c2);
        R(4, 5, 16, 1, c);
        R(3, 4, 1, 1, c);
        R(20, 4, 1, 1, cd);
        R(4, 6, 16, 1, cd);
        R(15, 1, 1, 4, cd);
        P(9, 2, cl);
        P(5, 5, cl);
        break;
      case 'police':
        R(6, 2, 12, 1, c);
        R(6, 3, 12, 3, c);
        R(17, 2, 1, 4, cd);
        R(7, 6, 10, 1, c2);
        R(7, 7, 10, 1, '#121218');
        P(8, 7, '#4a4a5a');
        P(11, 4, c3);
        P(12, 4, dk(c3, 0.3));
        P(11, 3, c3);
        P(8, 3, cl);
        break;
      case 'military':
        R(8, 2, 8, 1, c);
        R(7, 3, 10, 5, c);
        R(5, 8, 14, 1, cd);
        for (let y = 2; y <= 7; y++)
          for (let x = 7; x <= 16; x++) {
            const v = hsh(x, y) % 6;
            if (v === 0) P(x, y, cd);
            if (v === 1) P(x, y, cl);
          }
        R(16, 3, 1, 5, cd);
        P(9, 3, lt(c, 0.45));
        break;
      case 'hardhat':
        R(8, 2, 8, 1, c);
        R(7, 3, 10, 4, c);
        R(11, 2, 2, 5, cl);
        R(5, 7, 14, 1, cd);
        R(16, 3, 1, 4, cd);
        P(8, 3, lt(c, 0.5));
        break;
      case 'bandana':
        R(8, 4, 8, 1, c);
        R(7, 5, 10, 3, c);
        R(16, 5, 1, 3, cd);
        for (const [x, y] of [[9, 5], [12, 6], [14, 5], [10, 7], [8, 6]]) P(x, y, c2);
        P(17, 7, c);
        P(18, 7, c);
        P(18, 8, cd);
        P(19, 9, c);
        P(17, 8, cd);
        break;
      case 'headband':
        R(7, 7, 10, 1, c);
        P(16, 7, cd);
        P(17, 7, c);
        P(18, 8, c);
        P(18, 9, cd);
        P(19, 10, c);
        P(17, 8, cd);
        break;
      case 'hood': {
        const hc = c;
        R(7, 3, 10, 3, hc);
        R(6, 4, 1, 12, hc);
        R(17, 4, 1, 12, dk(hc, 0.25));
        R(7, 6, 1, 10, hc);
        R(16, 6, 1, 10, dk(hc, 0.25));
        R(8, 6, 8, 1, dk(hc, 0.45));
        P(8, 4, lt(hc, 0.25));
        R(7, 16, 10, 1, hc);
        break;
      }
      case 'ninja': {
        for (let y = 3; y <= 16; y++)
          for (let x = 7; x <= 16; x++) {
            if (y === 3 && (x < 8 || x > 15)) continue;
            if (y >= 9 && y <= 11 && x >= 8 && x <= 15) continue;
            P(x, y, x === 16 ? cd : c);
          }
        R(8, 8, 8, 1, cd);
        P(17, 6, c3);
        P(18, 6, c3);
        P(18, 7, dk(c3, 0.3));
        P(19, 8, c3);
        P(9, 4, cl);
        break;
      }
      case 'robot': {
        R(8, 3, 8, 1, c);
        R(7, 4, 10, 12, c);
        g.clear(7, 15 + B);
        g.clear(16, 15 + B);
        R(16, 4, 1, 11, cd);
        R(8, 4, 3, 1, cl);
        R(8, 9, 8, 3, c2);
        if (p.eyes === 'open') {
          P(10 + fx, 10, c3);
          P(13 + fx, 10, c3);
          P(11 + fx, 10, lt(c3, 0.3));
          P(14 + fx, 10, lt(c3, 0.3));
        } else if (p.eyes === 'dead') {
          P(10, 10, '#ff4040');
          P(13, 10, '#ff4040');
        } else {
          R(10 + fx, 11, 5, 1, dk(c3, 0.4));
        }
        for (let x = 9; x <= 14; x += 2) {
          P(x, 13, cd);
          P(x, 14, cd);
        }
        P(6, 10, c3);
        P(17, 10, c3);
        P(6, 11, cd);
        P(17, 11, cd);
        P(12, 2, cd);
        P(12, 1, c3);
        R(10, 16, 4, 1, cd);
        break;
      }
      case 'knight': {
        R(8, 3, 8, 1, c);
        R(7, 4, 10, 12, c);
        R(16, 4, 1, 12, cd);
        R(11, 3, 1, 7, cl);
        R(8, 10, 8, 1, '#151020');
        if (p.eyes === 'open') {
          P(9 + fx + 1, 10, '#f0f0ff');
          P(13 + fx, 10, '#f0f0ff');
        }
        for (let x = 9; x <= 14; x += 2) P(x, 13, cd);
        R(11, 0, 2, 3, c2);
        P(13, 1, c2);
        P(13, 2, dk(c2, 0.3));
        P(11, 0, lt(c2, 0.3));
        R(10, 16, 4, 1, cd);
        break;
      }
      case 'vader': {
        R(8, 2, 8, 1, c);
        R(6, 3, 12, 7, c);
        for (let y = 9; y <= 17; y++) {
          const s = y >= 13 ? 1 : 0;
          R(5 - s, y, 3, 1, c);
          R(16 + s, y, 3, 1, cd);
        }
        R(8, 9, 8, 7, '#2e2b38');
        R(17, 3, 1, 7, cd);
        P(8, 4, lt(c, 0.35));
        P(9, 3, lt(c, 0.35));
        if (p.eyes !== 'closed') {
          R(8, 10, 3, 1, c2);
          R(13, 10, 3, 1, c2);
          P(8, 11, dk(c2, 0.4));
          P(15, 11, dk(c2, 0.4));
        }
        R(10, 13, 4, 1, '#6a6a78');
        R(11, 14, 2, 1, '#6a6a78');
        P(10, 14, '#4a4a58');
        P(13, 14, '#4a4a58');
        R(9, 16, 6, 1, '#4a4a58');
        break;
      }
      case 'astronaut': {
        for (let y = 2; y <= 16; y++) {
          const half = Math.round(Math.sqrt(Math.max(0, 1 - ((y - 9.2) / 7.6) ** 2)) * 6.6);
          for (let x = 12 - half; x < 12 + half; x++) P(x, y, x >= 12 + half - 1 ? dk(c, 0.2) : c);
        }
        R(8, 6, 8, 8, c2);
        g.clear(8, 6 + B);
        g.clear(15, 6 + B);
        g.clear(8, 13 + B);
        g.clear(15, 13 + B);
        P(9, 7, '#ffffff');
        P(10, 7, lt(c2, 0.6));
        P(9, 8, lt(c2, 0.6));
        P(14, 12, lt(c2, 0.3));
        P(5, 9, '#ff5050');
        P(18, 9, '#50ff70');
        break;
      }
      case 'wizard':
        R(4, 6, 16, 1, c);
        R(19, 6, 1, 1, cd);
        R(7, 4, 10, 2, c);
        R(8, 2, 8, 2, c);
        R(9, 0, 6, 2, c);
        R(14, -1, 3, 1, c);
        R(16, 4, 1, 2, cd);
        R(15, 2, 1, 2, cd);
        P(10, 3, c2);
        P(11, 2, c2);
        P(13, 4, c3);
        R(7, 5, 10, 1, c3);
        break;
      case 'viking':
        R(8, 3, 8, 1, c);
        R(7, 4, 10, 3, c);
        R(16, 4, 1, 3, cd);
        R(6, 7, 12, 1, dk(c, 0.15));
        R(11, 3, 2, 4, cl);
        P(8, 7, c3);
        P(11, 7, c3);
        P(14, 7, c3);
        for (const [x, y] of [[6, 5], [5, 4], [5, 3], [4, 2], [4, 1]]) P(x, y, c2);
        for (const [x, y] of [[17, 5], [18, 4], [18, 3], [19, 2], [19, 1]]) P(x, y, dk(c2, 0.15));
        P(4, 1, lt(c2, 0.3));
        break;
      case 'horns':
        for (const [x, y] of [[6, 1], [6, 2], [7, 2], [7, 3], [8, 3], [8, 4]]) P(x, y, c);
        for (const [x, y] of [[17, 1], [17, 2], [16, 2], [16, 3], [15, 3], [15, 4]]) P(x, y, cd);
        P(6, 1, cl);
        P(17, 1, cl);
        break;
      case 'crown':
        R(8, 3, 8, 3, c);
        P(8, 2, c);
        P(8, 1, c);
        P(11, 2, c);
        P(12, 2, c);
        P(11, 1, c);
        P(15, 2, c);
        P(15, 1, c);
        R(15, 3, 1, 3, cd);
        P(10, 4, c2);
        P(13, 4, '#40a0ff');
        P(9, 3, lt(c, 0.5));
        R(8, 6, 8, 1, cd);
        break;
      case 'chef':
        R(8, 0, 8, 1, c);
        R(7, 1, 10, 4, c);
        g.clear(7, 1 + B);
        R(16, 1, 1, 4, dk(c, 0.15));
        P(10, 1, dk(c, 0.08));
        P(13, 2, dk(c, 0.08));
        R(7, 5, 10, 2, dk(c, 0.06));
        R(7, 6, 10, 1, dk(c, 0.15));
        break;
      case 'tophat':
      case 'fedora': {
        const tall = hat === 'tophat';
        const top = tall ? 0 : 2;
        R(8, top, 8, 6 - top, c);
        R(8, 5, 8, 1, c2);
        R(5, 6, 14, 1, c);
        R(5, 7, 1, 1, cd);
        R(18, 7, 1, 1, cd);
        R(15, top, 1, 5 - top, cd);
        P(9, top + 1, cl);
        if (!tall) {
          g.clear(11, top + B);
          g.clear(12, top + B);
        }
        break;
      }
      case 'pirate':
        R(6, 3, 12, 4, c);
        R(5, 2, 3, 2, c);
        R(16, 2, 3, 2, c);
        R(5, 6, 14, 1, cd);
        R(10, 1, 4, 2, c);
        P(11, 4, c2);
        P(12, 4, c2);
        P(11, 5, c2);
        P(12, 5, dk(c2, 0.2));
        P(17, 3, cd);
        break;
      case 'santa':
        R(8, 2, 8, 1, c);
        R(7, 3, 10, 3, c);
        R(16, 3, 1, 3, cd);
        R(16, 2, 2, 1, c);
        R(18, 3, 1, 2, c);
        P(19, 5, '#ffffff');
        P(19, 4, '#f0f0f0');
        R(6, 6, 12, 2, '#f4f4f4');
        R(6, 7, 12, 1, '#dadde8');
        P(9, 3, cl);
        break;
      case 'beanie':
        R(8, 3, 8, 1, c);
        R(7, 4, 10, 4, c);
        R(16, 4, 1, 4, cd);
        for (let x = 7; x <= 16; x += 2) P(x, 7, cd);
        R(11, 2, 2, 1, c2);
        P(9, 4, cl);
        break;
      case 'samurai':
        R(7, 3, 10, 4, c);
        R(5, 6, 3, 4, c);
        R(16, 6, 3, 4, cd);
        R(8, 2, 8, 1, c);
        R(7, 7, 10, 1, cd);
        P(9, 1, c2);
        P(8, 0, c2);
        P(14, 1, c2);
        P(15, 0, c2);
        R(10, 2, 4, 1, c2);
        P(11, 4, lt(c, 0.4));
        break;
      case 'headset':
        R(8, 3, 8, 1, c);
        P(7, 4, c);
        P(16, 4, c);
        R(6, 5, 1, 3, c);
        R(17, 5, 1, 3, c);
        R(5, 8, 2, 4, c);
        R(17, 8, 2, 4, cd);
        P(5, 9, c2);
        P(18, 9, c2);
        P(6, 12, c);
        P(7, 13, c);
        P(8, 14, c);
        P(9, 14, c2);
        break;
      case 'strawhat':
        R(8, 2, 8, 3, c);
        R(8, 4, 8, 1, c2);
        R(3, 5, 18, 1, c);
        R(4, 6, 16, 1, dk(c, 0.18));
        for (let x = 4; x <= 19; x += 2) P(x, 5, dk(c, 0.12));
        for (let x = 9; x <= 14; x += 2) P(x, 3, dk(c, 0.12));
        R(15, 2, 1, 2, cd);
        break;
      case 'turban':
        R(8, 1, 8, 1, c);
        R(7, 2, 10, 5, c);
        R(6, 4, 1, 3, c);
        R(17, 4, 1, 3, cd);
        for (let x = 7; x <= 16; x++) P(x, 3 + ((x >> 1) % 2), dk(c, 0.18));
        R(7, 7, 10, 1, dk(c, 0.12));
        P(11, 5, c2);
        P(12, 5, dk(c2, 0.2));
        P(11, 4, '#ffffff');
        R(16, 2, 1, 5, cd);
        break;
      case 'beret':
        R(7, 3, 11, 2, c);
        R(6, 4, 1, 1, c);
        R(7, 5, 10, 1, cd);
        P(12, 2, c);
        P(8, 3, cl);
        break;
    }
  }

  // ============ GLASSES / MASK ============
  if (d.glasses && !helm) {
    const c = d.glasses.color;
    const gs = d.glasses.style;
    const ey = 10;
    if (gs === 'sun') {
      R(8 + fx, ey, 8, 1, c);
      R(8 + fx, ey + 1, 3, 1, c);
      R(13 + fx, ey + 1, 3, 1, c);
      P(9 + fx, ey, lt(c, 0.45));
      P(14 + fx, ey, lt(c, 0.45));
      if (fx === 0) {
        P(7, ey, c);
        P(16, ey, c);
      }
    } else if (gs === 'visor') {
      R(7, ey, 10, 2, c);
      R(8 + fx, ey, 3, 1, lt(c, 0.5));
      R(16, ey, 1, 2, dk(c, 0.3));
    } else if (gs === 'patch') {
      R(9 + fx, ey, 2, 2, c);
      P(8, ey - 1, c);
      P(11 + fx, ey - 1, c);
      P(12 + fx, ey - 2, c);
      P(13 + fx, ey - 2, c);
      P(14 + fx, ey - 2, c);
      P(15 + fx, ey - 2, c);
      P(16, ey - 2, c);
    } else if (gs === 'round') {
      for (const ox of [8 + fx, 12 + fx]) {
        P(ox, ey, c);
        P(ox + 3, ey, c);
        P(ox + 1, ey - 1, c);
        P(ox + 2, ey - 1, c);
        P(ox + 1, ey + 2, c);
        P(ox + 2, ey + 2, c);
        P(ox, ey + 1, c);
        P(ox + 3, ey + 1, c);
      }
    }
  }
  if (d.mask && !helm) {
    const c = d.mask.color;
    const c2 = d.mask.color2 ?? lt(c, 0.5);
    if (d.mask.style === 'bandana') {
      for (let y = 12; y <= 15; y++) for (let x = 7; x <= 16; x++) {
        if (y === 15 && (x === 7 || x === 16)) continue;
        P(x, y, x === 16 ? dk(c, 0.3) : c);
      }
      R(9, 16, 6, 1, c);
      R(10, 17, 4, 1, dk(c, 0.15));
      R(11, 18, 2, 1, dk(c, 0.25));
      P(9, 13, c2);
      P(12, 14, c2);
      P(14, 13, c2);
      P(11, 16, c2);
    } else if (d.mask.style === 'surgical') {
      R(8, 12, 8, 4, c);
      R(8, 13, 8, 1, dk(c, 0.12));
      P(7, 12, '#eeeeee');
      P(16, 12, '#eeeeee');
    } else if (d.mask.style === 'hero') {
      R(7, 9, 10, 3, c);
      R(16, 9, 1, 3, dk(c, 0.3));
      P(9 + fx, 10, '#ffffff');
      P(10 + fx, 10, '#ffffff');
      P(13 + fx, 10, '#ffffff');
      P(14 + fx, 10, '#ffffff');
      if (p.eyes !== 'open') {
        R(9 + fx, 10, 2, 1, c);
        R(13 + fx, 10, 2, 1, c);
      }
    }
  }

  // ============ EXTRAS (front) ============
  if (ex.has('stitches') && !helm) {
    const sc = '#2a2020';
    R(13, 12, 3, 1, sc);
    P(13, 11, sc);
    P(15, 11, sc);
    P(13, 13, sc);
    P(15, 13, sc);
  }
  if (ex.has('scars')) {
    P(tx0 + 2, 19, '#b04040');
    P(tx0 + 3, 20, '#b04040');
    P(tx0 + 4, 21, '#b04040');
    P(14, 22, '#b04040');
    P(15, 21, '#b04040');
  }
  if (ex.has('wrapHead') && !helm) {
    for (let y = 4; y <= 15; y++)
      for (let x = 7; x <= 16; x++) {
        if (y >= 10 && y <= 11 && x >= 8 && x <= 15) continue;
        if ((x + y * 2) % 5 === 0) P(x, y, dk(skin, 0.25));
        else if ((x + y * 2) % 5 === 2) P(x, y, lt(skin, 0.25));
      }
    R(8, 4, 8, 1, skin);
    P(17, 6, skin);
    P(18, 7, skin);
  }
  if (ex.has('antenna')) {
    P(9, 3, '#6a7a5a');
    P(8, 2, '#6a7a5a');
    P(7, 1, '#f0f040');
    P(14, 3, '#6a7a5a');
    P(15, 2, '#6a7a5a');
    P(16, 1, '#f0f040');
  }
  if (ex.has('chestlight')) {
    R(11, 19, 2, 2, '#5fe3ff');
    P(11, 19, '#e0ffff');
  }
  if (ex.has('stethoscope')) {
    for (const [x, y] of [[10, 17], [9, 18], [9, 19], [9, 20], [10, 21], [13, 17], [14, 18], [14, 19]]) P(x, y, '#3a3a48');
    P(14, 20, '#c0c8d8');
  }
  if (ex.has('necklace')) {
    P(10, 17, '#f0d040');
    P(11, 18, '#f0d040');
    P(12, 18, '#f0d040');
    P(13, 17, '#f0d040');
    P(11, 19, '#e04060');
  }
  if (ex.has('neckerchief')) {
    R(10, 17, 4, 1, '#d02a2a');
    R(11, 18, 2, 1, '#b02020');
  }
  if (ex.has('studs')) {
    P(tx0 + 1, 18, '#e0e4f0');
    P(tx1 - 1, 18, '#e0e4f0');
    P(aL, 18, '#e0e4f0');
    P(aR + 1, 18, '#e0e4f0');
  }
  if (ex.has('bowtie')) {
    P(10, 17, '#d02a2a');
    P(11, 17, '#a01a1a');
    P(12, 17, '#a01a1a');
    P(13, 17, '#d02a2a');
  }
  if (d.cape?.color2) {
    P(tx0, 17, d.cape.color2);
    P(tx0 + 1, 17, d.cape.color2);
    P(tx1, 17, dk(d.cape.color2, 0.2));
    P(tx1 - 1, 17, d.cape.color2);
  }

  return g.outlined();
}

function P0(g: Grid, x: number, y: number, c: string) {
  g.set(x, y, c);
}