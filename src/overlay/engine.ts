import { CHARACTERS } from './characters';
import { type CharDef, SW, SH, paintCharacter, makePose, type Grid } from './sprites';
import { renderLabel, renderBadge, renderTextOnly, LABEL_PIX, LABEL_SHRINK } from './pixelText';
import type { Donation, TopDonator } from './api';

export interface Config {
  scale: number;
  labelScale: number;
  max: number;
  revealDelay: number;
  bottom: number;
  speed: number;
  margin: number;
  grass: boolean;
  grassHeight: number;
  grassY: number;
  grassColor: string;
  debug?: boolean;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const easeOutBack = (t: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
function hashStr(s: string) {
  let h = 2166136261;
  for (const ch of s) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
const ROWS = 37;
const LABEL_ON_SCREEN = (labelScale: number) => labelScale / LABEL_PIX / LABEL_SHRINK;

const KING = CHARACTERS.find((c) => c.id === 'king')!;
const REGULAR = CHARACTERS.filter((c) => !c.topOnly);

const spriteCache = new Map<string, HTMLCanvasElement>();
function gridToCanvas(g: Grid) {
  const c = document.createElement('canvas');
  c.width = SW;
  c.height = SH;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(SW, SH);
  for (let i = 0; i < g.c.length; i++) {
    const col = g.c[i];
    if (!col) continue;
    const n = parseInt(col.slice(1), 16);
    img.data[i * 4] = (n >> 16) & 255;
    img.data[i * 4 + 1] = (n >> 8) & 255;
    img.data[i * 4 + 2] = n & 255;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
function sprite(def: CharDef, key: string) {
  const k = def.id + '|' + key;
  let c = spriteCache.get(k);
  if (!c) {
    c = gridToCanvas(paintCharacter(def, makePose(key)));
    spriteCache.set(k, c);
  }
  return c;
}
function deadSprite(def: CharDef) {
  const k = def.id + '|__dead';
  let c = spriteCache.get(k);
  if (!c) {
    c = gridToCanvas(paintCharacter(def, makePose('dead')));
    spriteCache.set(k, c);
  }
  return c;
}

type State = 'fall' | 'idle' | 'walk' | 'dying';
interface Walker {
  id: number;
  don: Donation;
  def: CharDef;
  isKing: boolean;
  x: number;
  alt: number;
  dir: 1 | -1;
  state: State;
  stateT: number;
  idleDur: number;
  targetX: number;
  baseSpeed: number;
  speed: number;
  dist: number;
  blinkAt: number;
  blinkUntil: number;
  glance: number;
  glanceAt: number;
  glanceUntil: number;
  appearAt: number;
  fallSpeed: number;
  alpha: number;
  labelAlpha: number;
  laneY: number;
  lane: number;
  dusted: boolean;
  lastWasIdle: boolean;
  deathVy: number;
}
interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  g: number;
  life: number;
  max: number;
  size: number;
  color: string;
  twinkle?: boolean;
}
interface Pending {
  don: Donation;
  readyAt: number;
  def?: CharDef;
  isKingReveal?: boolean;
}
type RevealPhase = 'build' | 'label' | 'hold' | 'descend' | 'paused' | 'drop' | 'landing';
interface Reveal {
  don: Donation;
  def: CharDef;
  isKing: boolean;
  phase: RevealPhase;
  t: number;
  pixels: { x: number; y: number; c: string; at: number }[];
  buildDur: number;
  targetX: number;
  targetWalkerId: number | null;
  blinkAt: number;
  blinkUntil: number;
  sparkT: number;
  hoverX: number;
  hoverY: number;
  dropFromY: number;
  dropToY: number;
  bannerAlpha: number;
  startedAt: number;
}

export class Engine {
  private ctx: CanvasRenderingContext2D;
  private W = 0;
  private H = 0;
  private walkers: Walker[] = [];
  private queue: Pending[] = [];
  private reveal: Reveal | null = null;
  private particles: Particle[] = [];
  private now = 0;
  private last = 0;
  private raf = 0;
  private nextId = 1;
  private badge: { c: HTMLCanvasElement; until: number } | null = null;
  private frozen = false;
  private forceKingToken = 0;
  cfg: Config;
  private canvas: HTMLCanvasElement;

  private debug = false;
  private dbgFrames = 0;
  private dbgLastFpsT = 0;
  private dbgFps = 0;
  private dbgWorstFps = Infinity;
  private dbgLastLog = 0;
  private dbgLongFrameCount = 0;

  constructor(canvas: HTMLCanvasElement, cfg: Config) {
    this.canvas = canvas;
    this.cfg = cfg;
    this.debug = !!cfg.debug;
    this.ctx = canvas.getContext('2d')!;
    this.resize();
    window.addEventListener('resize', this.resize);
    this.last = performance.now() / 1000;
    this.now = this.last;
    this.dbgLastFpsT = this.now;
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.resize);
  }

  applyCfg(cfg: Config) {
    this.cfg = cfg;
    this.debug = !!cfg.debug;
    this.resize();
  }

  private logToServer(msg: string) {
    if (!this.debug) return;
    // eslint-disable-next-line no-console
    console.log('[OVERLAY]', msg);
    try {
      const body = JSON.stringify({ msg });
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/client-log', new Blob([body], { type: 'application/json' }));
      } else {
        fetch('/api/client-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true,
        }).catch(() => {});
      }
    } catch {
      /* ignore */
    }
  }

  setFrozen(v: boolean) {
    this.frozen = v;
    if (v) {
      for (const w of this.walkers) {
        if (w.state === 'walk') {
          w.state = 'idle';
          w.stateT = 0;
          w.idleDur = Infinity;
          w.glance = 1;
        }
      }
    } else {
      for (const w of this.walkers) {
        if (w.state === 'idle' && w.idleDur === Infinity) this.setIdle(w, rand(1, 3));
      }
    }
  }

  triggerForceKing(token: number) {
    if (token <= this.forceKingToken) return;
    this.forceKingToken = token;
    const king = this.walkers.find((w) => w.isKing && w.state !== 'dying');
    if (!king) return;
    const don: Donation = {
      key: `king-force-${token}`,
      name: king.don.name,
      amount: king.don.amount,
      time: Math.floor(Date.now() / 1000),
    };
    this.logToServer(`ForceKing requested for ${king.don.name}`);
    this.queue.push({ don, readyAt: this.now + 0.1, def: KING, isKingReveal: true });
  }

  private resize = () => {
    const dpr = window.devicePixelRatio || 1;
    this.W = window.innerWidth;
    this.H = window.innerHeight;
    this.canvas.width = Math.round(this.W * dpr);
    this.canvas.height = Math.round(this.H * dpr);
    this.canvas.style.width = this.W + 'px';
    this.canvas.style.height = this.H + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.imageSmoothingEnabled = false;
    for (const w of this.walkers) {
      w.x = clamp(w.x, this.cfg.margin, this.W - this.cfg.margin);
      w.targetX = clamp(w.targetX, this.cfg.margin, this.W - this.cfg.margin);
    }
  };

  private get ground() {
    return this.H - this.cfg.bottom;
  }

  showBadge(text: string, seconds: number) {
    this.badge = { c: renderBadge(text), until: this.now + seconds };
  }

  spawnInitial(list: Donation[]) {
    const s = this.cfg.scale / 3;
    const n = list.length;
    const usable = this.W - this.cfg.margin * 2;
    const slots = list.map((_, i) => i).sort(() => Math.random() - 0.5);
    list.forEach((don, i) => {
      const def = this.pickDef(don.name);
      const slotW = usable / Math.max(1, n);
      const x = this.cfg.margin + slotW * slots[i] + rand(slotW * 0.2, slotW * 0.8);
      const w = this.makeWalker(don, def, x, rand(90, 260) * s, false);
      w.state = 'fall';
      w.alpha = 0;
      w.labelAlpha = 0;
      w.appearAt = this.now + i * 0.22 + rand(0, 0.35);
      w.fallSpeed = rand(42, 64) * s;
      this.walkers.push(w);
    });
  }

  enqueue(don: Donation) {
    this.logToServer(`Enqueued donation: ${don.name} (${don.amount})`);
    this.queue.push({ don, readyAt: this.now + this.cfg.revealDelay });
  }

  setTopDonator(t: TopDonator, animate: boolean) {
    const don: Donation = { key: `king-${t.key}`, name: t.name, amount: t.amount, time: Math.floor(Date.now() / 1000) };
    const existingKing = this.walkers.find((w) => w.isKing && w.state !== 'dying');
    if (!existingKing) {
      const s = this.cfg.scale / 3;
      const x = this.W / 2 + rand(-this.W * 0.15, this.W * 0.15);
      const w = this.makeWalker(don, KING, x, rand(90, 260) * s, true);
      w.state = 'fall';
      w.alpha = 0;
      w.labelAlpha = 0;
      w.appearAt = this.now + 0.3;
      w.fallSpeed = rand(42, 64) * s;
      w.baseSpeed *= 0.6;
      w.speed = w.baseSpeed;
      this.walkers.push(w);
      this.logToServer(`Initial King spawned: ${t.name}`);
      return;
    }
    if (!animate) {
      existingKing.don = don;
      return;
    }
    this.scheduleTopChange(t);
  }

  updateTopAmount(t: TopDonator) {
    const king = this.walkers.find((w) => w.isKing && w.state !== 'dying');
    if (king) {
      king.don = { ...king.don, name: t.name, amount: t.amount, key: `king-${t.key}` };
      this.logToServer(`King amount updated: ${t.name} -> ${t.amount}`);
    }
  }

  scheduleTopChange(t: TopDonator) {
    const oldKing = this.walkers.find((w) => w.isKing && w.state !== 'dying');
    if (!oldKing) {
      const don: Donation = { key: `king-${t.key}`, name: t.name, amount: t.amount, time: Math.floor(Date.now() / 1000) };
      const s = this.cfg.scale / 3;
      const x = this.W / 2 + rand(-this.W * 0.15, this.W * 0.15);
      const w = this.makeWalker(don, KING, x, rand(90, 260) * s, true);
      w.state = 'fall';
      w.alpha = 0;
      w.labelAlpha = 0;
      w.appearAt = this.now + 0.3;
      w.fallSpeed = rand(42, 64) * s;
      w.baseSpeed *= 0.6;
      w.speed = w.baseSpeed;
      this.walkers.push(w);
      return;
    }
    const don: Donation = { key: `king-${t.key}`, name: t.name, amount: t.amount, time: Math.floor(Date.now() / 1000) };
    this.logToServer(`New King enqueued: ${t.name} (old: ${oldKing.don.name})`);
    this.queue.push({ don, readyAt: this.now, def: KING, isKingReveal: true });
  }

  private pickDef(name: string): CharDef {
    const used = new Map<string, string>();
    for (const w of this.walkers) if (w.state !== 'dying') used.set(w.def.id, w.don.name);
    if (this.reveal) used.set(this.reveal.def.id, this.reveal.don.name);
    const N = REGULAR.length;
    const base = hashStr(name.trim().toLowerCase()) % N;
    for (let i = 0; i < N; i++) {
      const d = REGULAR[(base + i) % N];
      const owner = used.get(d.id);
      if (owner === undefined || owner === name) return d;
    }
    return REGULAR[base];
  }

  private makeWalker(don: Donation, def: CharDef, x: number, alt: number, isKing: boolean): Walker {
    const s = this.cfg.scale / 3;
    const base = rand(14, 22) * s * this.cfg.speed;
    return {
      id: this.nextId++,
      don,
      def,
      isKing,
      x,
      alt,
      dir: Math.random() < 0.5 ? 1 : -1,
      state: 'idle',
      stateT: 0,
      idleDur: rand(1, 2),
      targetX: x,
      baseSpeed: base,
      speed: base,
      dist: 0,
      blinkAt: this.now + rand(0.5, 3),
      blinkUntil: 0,
      glance: 0,
      glanceAt: Infinity,
      glanceUntil: 0,
      appearAt: this.now,
      fallSpeed: 50,
      alpha: 1,
      labelAlpha: 1,
      laneY: 0,
      lane: 0,
      dusted: false,
      lastWasIdle: true,
      deathVy: 0,
    };
  }

  private setIdle(w: Walker, dur: number) {
    w.state = 'idle';
    w.stateT = 0;
    w.idleDur = dur;
    w.glance = 0;
    w.glanceAt = dur > 2.5 && Math.random() < 0.45 ? this.now + rand(0.8, dur - 1.5) : Infinity;
    w.lastWasIdle = true;
    w.blinkAt = Math.min(w.blinkAt, this.now + rand(0.3, 1.0));
  }

  private startWalk(w: Walker) {
    const m = this.cfg.margin;
    const s = this.cfg.scale / 3;
    let dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
    const third = (this.W - 2 * m) / 3;
    if (w.x < m + third * 0.5 && Math.random() < 0.75) dir = 1;
    if (w.x > this.W - m - third * 0.5 && Math.random() < 0.75) dir = -1;
    let dist = rand(40, 420) * s;
    let target = clamp(w.x + dir * dist, m, this.W - m);
    if (Math.abs(target - w.x) < 25 * s) {
      dir = (dir * -1) as 1 | -1;
      dist = rand(60, 300) * s;
      target = clamp(w.x + dir * dist, m, this.W - m);
    }
    w.targetX = target;
    w.dir = target >= w.x ? 1 : -1;
    w.speed = w.baseSpeed * rand(0.85, 1.15);
    w.state = 'walk';
    w.stateT = 0;
    w.lastWasIdle = false;
  }

  private decide(w: Walker) {
    if (this.frozen) {
      this.setIdle(w, Infinity);
      w.glance = 1;
      return;
    }
    const idleChance = w.lastWasIdle ? 0.15 : 0.55;
    if (Math.random() < idleChance) this.setIdle(w, rand(2.5, 7.5));
    else this.startWalk(w);
  }

  private dust(x: number, y: number, n = 8) {
    const s = this.cfg.scale;
    for (let i = 0; i < n; i++) {
      const dir = i % 2 ? 1 : -1;
      this.particles.push({
        x: x + dir * rand(2, 6) * s,
        y: y - rand(0, 2) * s,
        vx: dir * rand(8, 26) * (s / 3),
        vy: -rand(8, 26) * (s / 3),
        g: 30 * (s / 3),
        life: 0,
        max: rand(0.5, 0.9),
        size: Math.max(1, Math.round(s * rand(0.7, 1.2))),
        color: Math.random() < 0.5 ? '#e6dccb' : '#bfb3a0',
      });
    }
  }

  private sparkle(cx: number, cy: number, r: number, n: number, scale: number) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = rand(r * 0.4, r);
      this.particles.push({
        x: cx + Math.cos(a) * d,
        y: cy + Math.sin(a) * d * 0.8,
        vx: rand(-6, 6),
        vy: -rand(4, 18),
        g: 0,
        life: 0,
        max: rand(0.7, 1.5),
        size: Math.max(2, Math.round(scale * rand(0.35, 0.6))),
        color: Math.random() < 0.6 ? '#FFD400' : '#ffffff',
        twinkle: true,
      });
    }
  }

  private startDeath(w: Walker) {
    w.state = 'dying';
    w.stateT = 0;
    const s = this.cfg.scale / 3;
    w.deathVy = -rand(220, 280) * s;
    w.alt = 0;
    w.alpha = 1;
    w.labelAlpha = 0;
    this.logToServer(`Walker died: ${w.don.name} (isKing: ${w.isKing})`);
  }

  private pickVictim(): Walker | null {
    const candidates = this.walkers
      .filter((w) => !w.isKing && w.state !== 'dying')
      .sort((a, b) => a.don.time - b.don.time || a.id - b.id);
    if (!candidates.length) return null;
    const maxRegular = this.cfg.max - 1;
    if (candidates.length <= maxRegular) return null;
    return candidates[0];
  }

  private findSpot(): number {
    const m = this.cfg.margin;
    let best = this.W / 2;
    let bestD = -1;
    for (let i = 0; i < 6; i++) {
      const x = rand(m, this.W - m);
      let d = Infinity;
      for (const w of this.walkers) if (w.state !== 'dying') d = Math.min(d, Math.abs(w.x - x));
      if (d > bestD) {
        bestD = d;
        best = x;
      }
    }
    return best;
  }

  private startReveal(p: Pending) {
    const def = p.def ?? this.pickDef(p.don.name);
    const g = paintCharacter(def, makePose('idle'));
    const pixels: Reveal['pixels'] = [];
    for (let y = 0; y < SH; y++)
      for (let x = 0; x < SW; x++) {
        const c = g.get(x, y);
        if (c) pixels.push({ x, y, c, at: (SH - y) * 0.55 + Math.random() * 16 });
      }
    pixels.sort((a, b) => a.at - b.at);
    const buildDur = clamp(pixels.length * 0.0055, 2.6, 4.2);
    pixels.forEach((px, i) => (px.at = (i / pixels.length) * buildDur));

    let target: Walker | null = null;
    if (p.isKingReveal) {
      target = this.walkers.find((w) => w.isKing && w.state !== 'dying') || null;
    } else {
      const victim = this.pickVictim();
      const regulars = this.walkers
        .filter((w) => !w.isKing && w.state !== 'dying')
        .sort((a, b) => a.don.time - b.don.time || a.id - b.id);
      target = victim ?? regulars[0] ?? null;
    }

    this.reveal = {
      don: p.don,
      def,
      isKing: !!p.isKingReveal,
      phase: 'build',
      t: 0,
      pixels,
      buildDur,
      targetX: target ? target.x : this.findSpot(),
      targetWalkerId: target ? target.id : null,
      blinkAt: this.now + 1.2,
      blinkUntil: 0,
      sparkT: 0,
      hoverX: 0,
      hoverY: 0,
      dropFromY: 0,
      dropToY: 0,
      bannerAlpha: 0,
      startedAt: this.now,
    };
    this.logToServer(`Reveal started (isKing: ${this.reveal.isKing}, target: ${target ? target.don.name : 'none'})`);
  }

  private bigScale() {
    return Math.max(4, Math.floor(Math.min((this.H * 0.42) / SH, (this.W * 0.3) / SW)));
  }

  private loop = () => {
    const t = performance.now() / 1000;
    const rawDt = t - this.last;
    const dt = Math.min(0.05, Math.max(0, rawDt));
    this.last = t;
    this.now = t;

    if (this.debug) {
      this.dbgFrames++;
      if (rawDt > 0.1) this.dbgLongFrameCount++;
      const elapsed = t - this.dbgLastFpsT;
      if (elapsed >= 0.5) {
        this.dbgFps = this.dbgFrames / elapsed;
        if (this.dbgFps < this.dbgWorstFps) this.dbgWorstFps = this.dbgFps;
        this.dbgFrames = 0;
        this.dbgLastFpsT = t;
        if (t - this.dbgLastLog > 2) {
          this.dbgLastLog = t;
          this.logToServer(
            `fps=${this.dbgFps.toFixed(1)} worst=${this.dbgWorstFps.toFixed(1)} walkers=${this.walkers.length} dying=${this.walkers.filter((w) => w.state === 'dying').length} particles=${this.particles.length} queue=${this.queue.length} reveal=${this.reveal ? this.reveal.phase : '-'} long=${this.dbgLongFrameCount}`,
          );
          this.dbgLongFrameCount = 0;
        }
      }
    }

    try {
      this.update(dt);
      this.draw();
      if (this.debug) this.drawDebug();
    } catch (e) {
      this.logToServer(`ERROR in loop: ${(e as Error).message}`);
      // eslint-disable-next-line no-console
      console.error(e);
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  private update(dt: number) {
    const now = this.now;
    const s = this.cfg.scale;

    if (!this.reveal && this.queue.length && now >= this.queue[0].readyAt) {
      this.startReveal(this.queue.shift()!);
    }
    if (this.reveal) this.updateReveal(dt);

    for (const w of this.walkers) {
      if (w.state !== 'dying' && now >= w.blinkAt) {
        w.blinkUntil = now + 0.13;
        if (Math.random() < 0.3) w.blinkAt = now + 0.3;
        else w.blinkAt = now + (w.state === 'idle' ? rand(0.8, 2.2) : rand(2.5, 6));
      }
      w.stateT += dt;
      switch (w.state) {
        case 'fall': {
          if (now < w.appearAt) {
            w.stateT = 0;
            break;
          }
          w.alpha = Math.min(1, w.alpha + dt * 2.2);
          w.labelAlpha = w.alpha;
          const v = w.fallSpeed * (0.3 + 0.7 * Math.min(1, w.alt / (110 * (s / 3))));
          w.alt -= v * dt;
          if (w.alt <= 0) {
            w.alt = 0;
            w.alpha = 1;
            w.labelAlpha = 1;
            this.dust(w.x, this.ground, 8);
            this.setIdle(w, rand(0.8, 2.4));
          }
          break;
        }
        case 'idle': {
          if (this.frozen) {
            w.glance = 1;
            w.glanceAt = Infinity;
            break;
          }
          if (now >= w.glanceAt) {
            w.glance = Math.random() < 0.5 ? 1 : -1;
            w.glanceUntil = now + rand(0.9, 1.7);
            w.glanceAt = Infinity;
          }
          if (w.glance && now > w.glanceUntil) w.glance = 0;
          if (w.stateT >= w.idleDur) this.decide(w);
          break;
        }
        case 'walk': {
          if (this.frozen) {
            this.setIdle(w, Infinity);
            w.glance = 1;
            break;
          }
          const rem = Math.abs(w.targetX - w.x);
          const step = Math.min(rem, w.speed * dt);
          w.x += w.dir * step;
          w.dist += step;
          if (rem - step < 0.4) {
            w.x = w.targetX;
            this.decide(w);
          }
          break;
        }
        case 'dying': {
          w.deathVy += 900 * (s / 3) * dt;
          w.alt -= w.deathVy * dt;
          if (w.alt < -this.H * 1.2) w.alpha = 0;
          break;
        }
      }
    }
    this.walkers = this.walkers.filter((w) => {
      if (w.state === 'dying' && (w.alpha <= 0 || w.stateT > 2)) return false;
      return true;
    });

    for (const p of this.particles) {
      p.life += dt;
      p.vy += p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    this.particles = this.particles.filter((p) => p.life < p.max);
    if (this.particles.length > 400) this.particles.length = 400;

    this.layoutLabels(dt);
  }

  private updateReveal(dt: number) {
    if (!this.reveal) return;
    try {
      const r = this.reveal;
      const s = this.cfg.scale;
      r.t += dt;
      const Sb = this.bigScale();
      const cx = this.W / 2;
      const cy = this.H * 0.45;

      if (r.phase === 'build') {
        r.sparkT += dt;
        if (r.sparkT > 0.12) {
          r.sparkT = 0;
          this.sparkle(cx, cy, SW * Sb * 0.9, 2, Sb);
        }
        if (r.t >= r.buildDur + 0.35) {
          r.phase = 'label';
          r.t = 0;
          this.sparkle(cx, cy, SW * Sb, 14, Sb);
          this.logToServer(`Reveal phase -> label`);
        }
      } else if (r.phase === 'label') {
        if (r.isKing) r.bannerAlpha = clamp(r.t / 0.4, 0, 1);
        if (r.t >= 0.6) {
          r.phase = 'hold';
          r.t = 0;
          this.logToServer(`Reveal phase -> hold`);
        }
      } else if (r.phase === 'hold') {
        if (this.now >= r.blinkAt) {
          r.blinkUntil = this.now + 0.14;
          r.blinkAt = this.now + (Math.random() < 0.4 ? 0.32 : rand(0.9, 1.6));
        }
        if (r.t >= 3.4) {
          r.phase = 'descend';
          r.t = 0;
          const target = this.walkers.find((w) => w.id === r.targetWalkerId);
          const victimTop = this.ground - (target ? target.alt : 0) - ROWS * s;
          r.hoverX = target ? target.x : r.targetX;
          r.hoverY = victimTop - 1.6 * ROWS * s;
          r.dropFromY = r.hoverY;
          r.dropToY = victimTop;
          this.logToServer(`Reveal phase -> descend`);
        }
      } else if (r.phase === 'descend') {
        if (r.t >= 1.0) {
          r.phase = 'paused';
          r.t = 0;
          const target = this.walkers.find((w) => w.id === r.targetWalkerId);
          if (target) r.hoverX = target.x;
          const victimTop = this.ground - (target ? target.alt : 0) - ROWS * s;
          r.dropFromY = victimTop - 1.6 * ROWS * s;
          r.dropToY = victimTop;
          this.logToServer(`Reveal phase -> paused`);
        }
      } else if (r.phase === 'paused') {
        if (r.t >= 1.0) {
          r.phase = 'drop';
          r.t = 0;
          const target = this.walkers.find((w) => w.id === r.targetWalkerId);
          const victimTop = this.ground - (target ? target.alt : 0) - ROWS * s;
          r.dropFromY = victimTop - 1.6 * ROWS * s;
          r.dropToY = victimTop;
          this.logToServer(`Reveal phase -> drop (H: ${r.dropFromY.toFixed(0)} -> ${r.dropToY.toFixed(0)})`);
        }
      } else if (r.phase === 'drop') {
        if (r.t >= 0.1) {
          r.phase = 'landing';
          r.t = 0;
          const target = this.walkers.find((w) => w.id === r.targetWalkerId);
          const targetX = target ? target.x : r.hoverX;
          if (target && (target.state === 'idle' || target.state === 'walk')) {
            this.startDeath(target);
          }
          this.logToServer(`Reveal phase -> landing (victim: ${target ? target.don.name : 'none'})`);
          const w = this.makeWalker(r.don, r.def, targetX, 0, r.isKing);
          w.state = 'idle';
          w.stateT = 0;
          w.idleDur = rand(1.2, 2.2);
          w.glance = 0;
          w.glanceAt = Infinity;
          w.alpha = 1;
          w.labelAlpha = 1;
          w.alt = 0;
          w.appearAt = this.now;
          if (r.isKing) {
            w.baseSpeed *= 0.6;
            w.speed = w.baseSpeed;
          }
          this.walkers.push(w);
          this.dust(w.x, this.ground, 10);
          if (r.isKing) this.sparkle(w.x, this.ground - ROWS * s * 0.5, SW * s, 10, s);
          this.logToServer(`New walker added: ${r.don.name} (isKing: ${r.isKing}) at x=${w.x.toFixed(0)}`);
        }
      } else if (r.phase === 'landing') {
        if (r.isKing) r.bannerAlpha = clamp(1 - r.t / 0.4, 0, 1);
        if (r.t >= 0.45) {
          this.reveal = null;
          this.logToServer(`Reveal finished (null)`);
        }
      }
    } catch (e) {
      this.logToServer(`ERROR in updateReveal: ${(e as Error).message}`);
      // eslint-disable-next-line no-console
      console.error(e);
      this.reveal = null;
    }
  }

  private layoutLabels(dt: number) {
    const ls = LABEL_ON_SCREEN(this.cfg.labelScale);
    const items = this.walkers.filter((w) => w.state !== 'dying').sort((a, b) => a.x - b.x);
    const placed: { x0: number; x1: number; lane: number }[] = [];
    for (const w of items) {
      const L = renderLabel(w.don.name, w.don.amount);
      const lw = Math.round(L.width * ls);
      const lh = Math.round(L.height * ls);
      const x0 = w.x - lw / 2 - 3;
      const x1 = w.x + lw / 2 + 3;
      let lane = 0;
      while (lane < 2 && placed.some((p) => p.lane === lane && p.x0 < x1 && p.x1 > x0)) lane++;
      placed.push({ x0, x1, lane });
      w.lane = lane;
      const target = lane * (lh - 2 * ls + 2);
      w.laneY += (target - w.laneY) * Math.min(1, dt * 3);
    }
  }

  private poseKey(w: Walker): string {
    const blink = this.now < w.blinkUntil ? '-c' : '';
    switch (w.state) {
      case 'walk': {
        const step = 1.4 * this.cfg.scale;
        return 'walk' + (Math.floor(w.dist / step) % 4) + blink;
      }
      case 'idle':
        return (w.glance === 1 ? 'idleR' : w.glance === -1 ? 'idleL' : 'idle') + blink;
      case 'dying':
        return 'dead';
      default:
        return 'idle' + blink;
    }
  }

  private drawShadow(x: number, alt: number, s: number, alpha: number) {
    const ctx = this.ctx;
    const k = clamp(1 - alt / (300 * (s / 3)), 0.25, 1);
    const w = Math.round(12 * s * k);
    const gy = Math.round(this.ground - s * 0.5);
    ctx.globalAlpha = 0.22 * alpha * k;
    ctx.fillStyle = '#000';
    ctx.fillRect(Math.round(x - w / 2), gy, w, Math.max(1, Math.round(s)));
    ctx.fillRect(Math.round(x - w / 2 + s), gy - Math.round(s * 0.5), Math.max(1, w - 2 * s), Math.max(1, Math.round(s * 0.5)));
    ctx.globalAlpha = 1;
  }

  private drawGrass() {
    if (!this.cfg.grass) return;
    const ctx = this.ctx;
    const gh = Math.max(2, this.cfg.grassHeight);
    const gy = Math.round(this.ground + this.cfg.grassY);
    const s = this.cfg.scale;
    ctx.fillStyle = this.cfg.grassColor;
    ctx.fillRect(0, gy, this.W, gh);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    const step = Math.max(2, Math.round(s * 0.35));
    for (let x = 0; x < this.W; x += step * 2) {
      const hh = ((x * 7) % 3) + 1;
      ctx.fillRect(x, gy - hh, step, hh);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    for (let x = step; x < this.W; x += step * 3) {
      const hh = ((x * 5) % 2) + 1;
      ctx.fillRect(x, gy + gh - hh, step, hh);
    }
  }

  private draw() {
    const ctx = this.ctx;
    const s = this.cfg.scale;
    ctx.clearRect(0, 0, this.W, this.H);
    ctx.imageSmoothingEnabled = false;
    const ground = this.ground;

    this.drawGrass();

    const living = this.walkers.filter((w) => w.state !== 'dying');
    const dying = this.walkers.filter((w) => w.state === 'dying');

    for (const w of living) {
      if (w.state === 'fall' && this.now < w.appearAt) continue;
      if (w.alpha <= 0) continue;
      const spr = sprite(w.def, this.poseKey(w));
      const x = Math.round(w.x);
      this.drawShadow(x, w.alt, s, w.alpha);
      ctx.globalAlpha = w.alpha;
      const top = Math.round(ground - ROWS * s - w.alt);
      ctx.save();
      if (w.dir === -1) {
        ctx.translate(x, 0);
        ctx.scale(-1, 1);
        ctx.translate(-x, 0);
      }
      ctx.drawImage(spr, x - Math.round((SW * s) / 2), top, SW * s, SH * s);
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    for (const w of dying) {
      if (w.alpha <= 0) continue;
      const spr = deadSprite(w.def);
      const x = Math.round(w.x);
      ctx.globalAlpha = w.alpha;
      ctx.drawImage(spr, x - Math.round((SW * s) / 2), Math.round(ground - ROWS * s - w.alt), SW * s, SH * s);
      ctx.globalAlpha = 1;
    }

    const ls = LABEL_ON_SCREEN(this.cfg.labelScale);
    for (const w of living) {
      if (w.labelAlpha <= 0) continue;
      if (w.state === 'fall' && this.now < w.appearAt) continue;
      if (w.alpha <= 0) continue;
      const L = renderLabel(w.don.name, w.don.amount);
      const lw = Math.round(L.width * ls);
      const lh = Math.round(L.height * ls);
      const top = ground - ROWS * s - w.alt;
      const lx = Math.round(clamp(w.x - lw / 2, 2, this.W - lw - 2));
      const ly = Math.round(top + 1 * s - lh - 2 - w.laneY);
      ctx.globalAlpha = w.labelAlpha * w.alpha;
      ctx.drawImage(L, lx, ly, lw, lh);
      ctx.globalAlpha = 1;
    }

    if (this.reveal) this.drawReveal();

    for (const p of this.particles) {
      const k = 1 - p.life / p.max;
      ctx.globalAlpha = p.twinkle ? k * (0.5 + 0.5 * Math.abs(Math.sin(p.life * 14))) : k;
      ctx.fillStyle = p.color;
      const sz = p.size;
      if (p.twinkle && sz >= 3) {
        const u = Math.max(1, Math.round(sz / 3));
        ctx.fillRect(Math.round(p.x - u / 2), Math.round(p.y - sz / 2 - u), u, sz + 2 * u);
        ctx.fillRect(Math.round(p.x - sz / 2 - u), Math.round(p.y - u / 2), sz + 2 * u, u);
      } else ctx.fillRect(Math.round(p.x), Math.round(p.y), sz, sz);
    }
    ctx.globalAlpha = 1;

    if (this.badge && this.now < this.badge.until) {
      const k = clamp(this.badge.until - this.now, 0, 1);
      ctx.globalAlpha = Math.min(1, k);
      const b = this.badge.c;
      ctx.drawImage(b, 12, 12, b.width * 2, b.height * 2);
      ctx.globalAlpha = 1;
    }
  }

  private drawReveal() {
    if (!this.reveal) return;
    try {
      const ctx = this.ctx;
      const r = this.reveal;
      const Sb = this.bigScale();
      const cx = this.W / 2;
      const cy = this.H * 0.45;
      const left = Math.round(cx - (SW * Sb) / 2);
      const top = Math.round(cy - (SH * Sb) / 2);
      const bigLs = Math.max(1, Math.round(Sb / 3.2)) / LABEL_PIX;
      const smallLs = LABEL_ON_SCREEN(this.cfg.labelScale);
      const s = this.cfg.scale;

      if (r.isKing && r.bannerAlpha > 0) {
        const tc = renderTextOnly('NEW KING', '#FFD400');
        const scale = 6;
        const bw = tc.width * scale;
        const bh = tc.height * scale;
        const bx = Math.round(clamp(cx - bw / 2, 2, this.W - bw - 2));
        const by = Math.round(top - bh - 30);
        ctx.globalAlpha = r.bannerAlpha;
        ctx.drawImage(tc, bx, by, bw, bh);
        ctx.globalAlpha = 1;
      }

      let glow = 1;
      if (r.phase === 'build') glow = Math.min(1, r.t / 0.8);
      if (r.phase === 'descend' || r.phase === 'paused' || r.phase === 'drop' || r.phase === 'landing')
        glow = Math.max(0, 1 - r.t / 1.0);
      if (glow > 0) {
        const rad = SW * Sb * 1.25;
        const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
        gr.addColorStop(0, 'rgba(255,212,0,0.28)');
        gr.addColorStop(0.5, 'rgba(255,170,0,0.10)');
        gr.addColorStop(1, 'rgba(255,170,0,0)');
        ctx.globalAlpha = glow;
        ctx.fillStyle = gr;
        ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
        ctx.globalAlpha = 1;
      }

      if (r.phase === 'build') {
        for (const p of r.pixels) {
          if (r.t < p.at) break;
          const k = (r.t - p.at) / 0.25;
          const px = left + p.x * Sb;
          const py = top + p.y * Sb;
          ctx.fillStyle = p.c;
          ctx.fillRect(px, py, Sb, Sb);
          if (k < 1) {
            const pop = Math.round((1 - k) * Sb * 0.35);
            ctx.globalAlpha = 1 - k;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(px - pop, py - pop, Sb + pop * 2, Sb + pop * 2);
            ctx.globalAlpha = 1;
          }
        }
        return;
      }

      const blink = this.now < r.blinkUntil ? '-c' : '';

      if (r.phase === 'label' || r.phase === 'hold') {
        const bob = r.phase === 'hold' ? Math.round(Math.sin(r.t * 2.2) * 0.5) * Sb : 0;
        ctx.drawImage(sprite(r.def, 'idle' + blink), left, top + bob, SW * Sb, SH * Sb);
        const p = r.phase === 'label' ? clamp(r.t / 0.5, 0, 1) : 1;
        const ls = Math.max(1 / LABEL_PIX, bigLs * clamp(easeOutBack(p), 0, 1.2));
        const L = renderLabel(r.don.name, r.don.amount);
        const lw = Math.round(L.width * ls);
        const lh = Math.round(L.height * ls);
        ctx.globalAlpha = clamp(p * 2, 0, 1);
        ctx.drawImage(L, Math.round(cx - lw / 2), Math.round(top + 1 * Sb - lh - 6), lw, lh);
        ctx.globalAlpha = 1;
        return;
      }

      let feetX = 0;
      let feetY = 0;
      let sc = s;
      let labelAlpha = 1;
      const L = renderLabel(r.don.name, r.don.amount);

      if (r.phase === 'descend') {
        const p = clamp(r.t / 1.0, 0, 1);
        const e = p * p * (3 - 2 * p);
        const fromX = cx;
        const fromY = top + ROWS * Sb;
        feetX = fromX + (r.hoverX - fromX) * e;
        feetY = fromY + (r.hoverY - fromY) * e;
        sc = Sb + (s - Sb) * e;
        labelAlpha = 1;
      } else if (r.phase === 'paused') {
        feetX = r.hoverX;
        feetY = r.hoverY;
        sc = s;
      } else if (r.phase === 'drop') {
        const p = clamp(r.t / 0.1, 0, 1);
        const e = p * p;
        feetX = r.hoverX;
        feetY = r.dropFromY + (r.dropToY - r.dropFromY) * e;
        sc = s;
      } else {
        const p = clamp(r.t / 0.45, 0, 1);
        feetX = r.hoverX;
        feetY = r.dropToY;
        sc = s * (1 - 0.12 * (1 - p) * (1 - p));
        labelAlpha = 1 - p;
      }

      const sTop = feetY - ROWS * sc;
      ctx.drawImage(sprite(r.def, 'idle' + blink), Math.round(feetX - (SW * sc) / 2), Math.round(sTop), Math.round(SW * sc), Math.round(SH * sc));
      if (labelAlpha > 0) {
        const ls2 = r.phase === 'descend' ? bigLs + (smallLs - bigLs) * clamp(r.t / 1.0, 0, 1) : smallLs;
        const lw = Math.round(L.width * ls2);
        const lh = Math.round(L.height * ls2);
        ctx.globalAlpha = labelAlpha;
        ctx.drawImage(L, Math.round(clamp(feetX - lw / 2, 2, this.W - lw - 2)), Math.round(sTop - lh - 6), lw, lh);
        ctx.globalAlpha = 1;
      }
    } catch (e) {
      this.logToServer(`ERROR in drawReveal: ${(e as Error).message}`);
      // eslint-disable-next-line no-console
      console.error(e);
    }
  }

  private drawDebug() {
    const ctx = this.ctx;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.font = '14px monospace';
    ctx.textBaseline = 'top';
    const lines = [
      `FPS ${this.dbgFps.toFixed(1)}  worst ${this.dbgWorstFps.toFixed(1)}`,
      `walkers ${this.walkers.length}  dying ${this.walkers.filter((w) => w.state === 'dying').length}`,
      `particles ${this.particles.length}  queue ${this.queue.length}`,
      `reveal ${this.reveal ? this.reveal.phase : '-'}`,
    ];
    let y = 12;
    for (const line of lines) {
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(10, y - 2, ctx.measureText(line).width + 8, 18);
      ctx.fillStyle = this.dbgFps < 30 ? '#ff5555' : '#7fff7f';
      ctx.fillText(line, 14, y);
      y += 20;
    }
    ctx.restore();
  }
}