import { useEffect, useRef } from 'react';
import '@fontsource/vazirmatn/700.css';
import { Engine, type Config } from './overlay/engine';
import {
  detectSource,
  fetchDonations,
  fetchTopDonator,
  fetchSettings,
  getStatus,
  type Donation,
  type Source,
  type TopDonator,
  type Settings,
} from './overlay/api';
import { ensureFonts, clearLabelCache, setNameFontPx } from './overlay/pixelText';

function readConfig(settings: Settings | null): Config & {
  poll: number;
  fontPx: number;
  maxNormal: number;
  frozen: boolean;
  forceKingToken: number;
  debug: boolean;
  /** "sibmo" | "reymit" — informational only; the server drives the actual switch. */
  platform: 'sibmo' | 'reymit';
} {
  const q = new URLSearchParams(location.search);
  const num = (k: string, d: number) => {
    const v = parseFloat(q.get(k) ?? '');
    return Number.isFinite(v) ? v : d;
  };
  const H = window.innerHeight || 1080;
  const qScale = num('scale', 0);
  const qLabel = num('label', 0);
  const qFont = num('font', 0);
  const qMax = num('max', 0);
  const maxNormal = qMax > 0 ? Math.round(qMax) : Math.max(1, Math.round(settings?.maxNormal || 5));

  // Platform resolution order:
  //   1. ?platform=reymit|sibmo in URL (highest priority, per-page override)
  //   2. settings.platform coming from /api/settings (server-driven switch)
  //   3. fallback to "sibmo"
  const qPlatform = (q.get('platform') ?? '').toLowerCase();
  const platform: 'sibmo' | 'reymit' =
    qPlatform === 'reymit' || qPlatform === 'sibmo'
      ? (qPlatform as 'sibmo' | 'reymit')
      : settings?.platform === 'reymit'
        ? 'reymit'
        : 'sibmo';

  return {
    scale: qScale > 0 ? Math.round(qScale) : settings && settings.scale > 0 ? Math.round(settings.scale) : Math.max(1, Math.round(H / 360)),
    labelScale:
      qLabel > 0
        ? Math.round(qLabel)
        : settings && settings.labelScale > 0
          ? Math.round(settings.labelScale)
          : Math.max(1, Math.round(H / 540)),
    max: 1 + maxNormal,
    maxNormal,
    revealDelay: Math.max(0, num('delay', settings?.revealDelay ?? 10)),
    bottom: num('bottom', settings?.bottom ?? 6),
    speed: Math.max(0.2, num('speed', settings?.speed ?? 1)),
    margin: num('margin', settings?.margin ?? 40),
    poll: Math.max(3, num('poll', settings?.poll ?? 10)),
    // IMPORTANT: do NOT Math.round the font size, so fractional changes
    // (e.g. 12 -> 12.4) actually propagate and trigger a rebuild.
    fontPx:
      qFont > 0
        ? qFont
        : settings && settings.fontPx > 0
          ? settings.fontPx
          : Math.max(8, Math.round(H / 90)),
    frozen: !!settings?.frozen || q.get('frozen') === '1',
    grass: settings?.grass ?? true,
    grassHeight: settings?.grassHeight ?? 14,
    grassY: settings?.grassY ?? 0,
    grassColor: settings?.grassColor ?? '#4a9a3a',
    forceKingToken: settings?.forceKingToken ?? 0,
    debug: q.get('debug') === '1',
    platform,
  };
}

export default function App() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    let engine: Engine | null = null;
    let stopped = false;
    let timer = 0;
    let topTimer = 0;
    let settingsTimer = 0;
    let lastSettingsJson = '';
    let source: Source = 'demo';
    let currentCfg: ReturnType<typeof readConfig> | null = null;

    // Tracks which platform the current `seen` set belongs to.
    // When the server reports a different platform, we KEEP `seen` intact
    // (per "no behaviour change" requirement) but log the transition so a
    // manual OBS refresh can start from a clean slate if the user prefers.
    let currentPlatform: 'sibmo' | 'reymit' = 'sibmo';

    const seen = new Set<string>();
    let initialised = false;
    let maxTime = 0;
    let currentTop: TopDonator | null = null;

    const startEngine = (settings: Settings | null) => {
      if (engine) engine.destroy();
      const cfg = readConfig(settings);
      currentCfg = cfg;
      currentPlatform = cfg.platform;
      // setNameFontPx internally clears the label cache if the size changed,
      // so cached labels rendered with the old size are never reused.
      setNameFontPx(cfg.fontPx);
      engine = new Engine(canvas, cfg);
      if (cfg.frozen) engine.setFrozen(true);
      seen.clear();
      initialised = false;
      maxTime = 0;
      currentTop = null;
      // Re-load the Vazirmatn web font at the new pixel size so the first
      // rendered label is not stuck with the fallback font.
      void ensureFonts();
    };

    const poll = async () => {
      if (stopped || !engine) return;
      const list = await fetchDonations(source);
      if (list && engine && !stopped) {
        for (const d of list) if (d.time > maxTime) maxTime = d.time;
        if (!initialised) {
          initialised = true;
          list.forEach((d) => seen.add(d.key));
          const initial: Donation[] = list.slice(0, currentCfg!.maxNormal).reverse();
          engine.spawnInitial(initial);
        } else {
          const fresh = list.filter((d) => !seen.has(d.key)).sort((a, b) => a.time - b.time);
          for (const d of fresh) {
            seen.add(d.key);
            if (maxTime && d.time && d.time < maxTime - 180) continue;
            engine.enqueue(d);
          }
        }
      }
      timer = window.setTimeout(poll, (source === 'demo' ? 3 : currentCfg?.poll ?? 10) * 1000);
    };

    const pollTop = async () => {
      if (stopped || !engine) return;
      const t = await fetchTopDonator(source);
      if (engine && !stopped && t) {
        if (!currentTop) {
          currentTop = t;
          engine.setTopDonator(t, false);
        } else if (t.key !== currentTop.key) {
          const nameChanged = t.name !== currentTop.name;
          currentTop = t;
          if (nameChanged) {
            engine.scheduleTopChange(t);
          } else {
            engine.updateTopAmount(t);
          }
        }
      }
      topTimer = window.setTimeout(pollTop, (source === 'demo' ? 6 : currentCfg?.poll ?? 10) * 1000);
    };

    const pollSettings = async () => {
      if (stopped) return;
      if (source === 'local') {
        const s = await fetchSettings();
        if (s && !stopped && engine) {
          const j = JSON.stringify(s);
          if (j !== lastSettingsJson) {
            lastSettingsJson = j;
            const old = currentCfg!;
            const next = readConfig(s);

            // Detect platform switch (server-driven). We do NOT restart the
            // engine or clear `seen` here, to preserve existing behaviour.
            if (next.platform !== currentPlatform) {
              // eslint-disable-next-line no-console
              console.log(`[OVERLAY] platform switched: ${currentPlatform} -> ${next.platform}`);
              currentPlatform = next.platform;
            }

            const structural =
              old.maxNormal !== next.maxNormal ||
              old.scale !== next.scale ||
              old.labelScale !== next.labelScale ||
              old.fontPx !== next.fontPx;
            if (structural) {
              startEngine(s);
            } else {
              currentCfg = next;
              engine.applyCfg(next);
              engine.setFrozen(next.frozen);
            }
            if (s.forceKingToken && s.forceKingToken !== (old.forceKingToken ?? 0) && engine) {
              engine.triggerForceKing(s.forceKingToken);
            }
          }
        }
      }
      settingsTimer = window.setTimeout(pollSettings, 2000);
    };

    (async () => {
      await ensureFonts();
      clearLabelCache();
      source = await detectSource();
      if (stopped) return;

      let settings: Settings | null = null;
      if (source === 'local') settings = await fetchSettings();
      startEngine(settings);
      lastSettingsJson = settings ? JSON.stringify(settings) : '';

      const status = await getStatus();
      if (status?.api_empty && source === 'local') {
        const label =
          status.platform === 'reymit'
            ? 'توکن ریمیت خالی است یا نامعتبر'
            : 'API خالی است یا به اشتباه وارد شده';
        engine!.showBadge(label, 999999);
      }
      if (source === 'demo') engine!.showBadge('DEMO MODE - سرور پایتون وصل نیست', 14);

      poll();
      pollTop();
      pollSettings();
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(topTimer);
      clearTimeout(settingsTimer);
      engine?.destroy();
    };
  }, []);

  return <canvas ref={ref} className="fixed inset-0 block pointer-events-none" style={{ imageRendering: 'pixelated' }} />;
}