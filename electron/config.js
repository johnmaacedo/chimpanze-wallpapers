'use strict';
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const log = require('./log');
const { defaultShortcuts } = require('./shortcuts');

const CONFIG_VERSION = 1;

function defaultGlobal() {
  return {
    startWithWindows: true,
    pauseOnFullscreen: true,
    pauseOnMaximized: false,
    syncWindows: 'onExit', // 'onExit' | 'always' | 'never'
    uiOpacity: 1,
    // Interface colours: 'cocoa' (marrom, padrão), 'dark' or 'light'.
    theme: 'cocoa',
    reduceMotion: false,
    defaultTransition: 'random',
    transitionMs: 1600,
    transitionIntensity: 1,
    transitionsOff: ['slices'],
    parallax: false, // 2.5D depth parallax (off until the user switches it on)
    parallaxStrength: 1, // 0.1–3: how far the layers travel
    parallaxSpeed: 1, // 0.1–4: camera loop speed (1× = 12 s per loop)
    parallaxPreset: 'auto', // auto (each picture analysed) | anime | landscape | real | custom
    parallaxMotion: 'auto', // camera path in the presets: auto | orbit | walk | travel | dolly | float | breathe | sway
    parallaxStyle: 'orbit', // orbit | walk | travel | dolly | float (custom only)
    parallaxDolly: 1, // 0–3: push-in depth of the camera path
    parallaxFocus: 0.35, // 0 = background still … 1 = nearest layer still
    parallaxBlur: 0.2, // 0–1: background blur (depth of field)
    parallaxMouse: true,
    // Modo seguro: wallpapers with explicit nudity are left out of the lists and the rotation.
    safeMode: false,
    safeModeLevel: 'suggestive', // suggestive (sexualized + nudity) | explicit (only explicit nudity)
    chatgpt: { autoType: true, autoSend: true, newChat: true },
    easing: 'easeInOutCubic',
    preferUpscaled: true,
    upscale: {
      mode: 'auto', // auto | anime | render | photo | landscape (art = old name of render)
      level: 'medium', // light | medium | strong
      fidelity: null, // null = the level's own; 0..1 = how much of the original is kept
      animeModel: 'realesrgan-x4plus-anime',
      photoModel: 'ultrasharp-4x',
      artModel: 'digital-art-4x',
      target: '4k', // 4k | monitor | x2 | x4
      format: 'png', // png | jpg | webp
      gpu: 'auto',
      skipIfLarger: true,
    },
    editPresets: [],
    shortcuts: defaultShortcuts(), // global keyboard shortcuts (see shortcuts.js)
    // Ambient music of the wallpaper on the main monitor (a YouTube video chosen per wallpaper).
    // Wallpaper folders kept in the Galeria (besides the ones the monitors use).
    folders: [],
    music: { enabled: true, volume: 0.15, categories: [], follow: '' }, // follow: monitor id whose wallpaper sets the music ('' = main monitor) // categories: [{ id, name, tracks: [{ id, title, channel, length }] }]
    compactCorner: 'br',
    firstRunDone: false,
  };
}

function defaultMonitor(id) {
  return {
    id,
    name: '',
    alias: '',
    lastSeen: 0,
    lastRect: null,
    folder: '',
    includeSubfolders: false,
    intervalSec: 300,
    auto: true,
    order: 'random', // random | sequential
    transition: 'inherit', // inherit | random | <name>
    transitionMs: 0, // 0 = inherit
    easing: 'inherit',
    fit: 'cover', // cover | contain | stretch | center
    kenBurns: true,
    fixed: '',
    current: '',
    enabled: true,
  };
}

const imageKey = (file) => path.resolve(String(file)).toLowerCase();

class ConfigStore {
  constructor() {
    this.dir = app.getPath('userData');
    this.file = path.join(this.dir, 'config.json');
    this.data = null;
    this._timer = null;
  }

  load() {
    let data = null;
    try {
      if (fs.existsSync(this.file)) data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      log.error('config: falha ao ler, usando backup', err);
      try { data = JSON.parse(fs.readFileSync(this.file + '.bak', 'utf8')); } catch (_) { data = null; }
    }
    if (!data) {
      data = { version: CONFIG_VERSION, global: defaultGlobal(), monitors: {} };
      this._migrateV5(data);
    }
    data.global = deepMerge(defaultGlobal(), data.global || {});
    // Settings of removed features (video AI) are dropped.
    for (const k of ['animatedFolder', 'comfy', 'ollama']) delete data.global[k];
    // 1.8.1: the safe mode has two levels (the old strict/normal/relaxed become "suggestive").
    if (!['suggestive', 'explicit'].includes(data.global.safeModeLevel)) data.global.safeModeLevel = 'suggestive';
    // 1.5.1: the parallax becomes a default feature (switched on once for everyone).
    if (!data.global.parallaxV151) {
      data.global.parallax = true;
      if (!(Number(data.global.parallaxStrength) > 1)) data.global.parallaxStrength = 1;
      data.global.parallaxV151 = true;
    }
    // 1.5.2: presets with per-picture analysis; the sliders become multipliers of the safe limit.
    if (!data.global.parallaxV152) {
      data.global.parallaxPreset = 'auto';
      data.global.parallaxStrength = 1;
      data.global.parallaxSpeed = 1;
      data.global.parallaxV152 = true;
    }
    // 1.9.0: the 3D depth effect starts switched off for everyone (it only runs when the user
    // turns it on), and the eye blinking was removed.
    if (!data.global.parallaxV190) {
      data.global.parallax = false;
      data.global.parallaxV190 = true;
    }
    delete data.global.parallaxBlink;
    data.monitors = data.monitors || {};
    data.images = data.images && typeof data.images === 'object' ? data.images : {};
    for (const o of Object.values(data.images)) if (o && typeof o === 'object') delete o.blink;
    for (const id of Object.keys(data.monitors)) {
      data.monitors[id] = Object.assign(defaultMonitor(id), data.monitors[id]);
    }
    this.data = data;
    return data;
  }

  _migrateV5(data) {
    // Imports the settings of the old "WallpaperPorMonitor" PowerShell app.
    try {
      const appData = app.getPath('appData');
      const candidates = ['config-v5.json', 'config-v4.json', 'config-v3.json']
        .map((f) => path.join(appData, 'WallpaperPorMonitor', f));
      const file = candidates.find((f) => fs.existsSync(f));
      if (!file) return;
      let raw = fs.readFileSync(file, 'utf8');
      if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
      const old = JSON.parse(raw);
      const fitMap = { Fill: 'cover', Fit: 'contain', Stretch: 'stretch', Center: 'center', Tile: 'cover', Span: 'cover' };
      const fit = fitMap[old.Position] || 'cover';
      for (const m of [].concat(old.Monitors || [])) {
        if (!m || !m.MonitorId) continue;
        const cfg = defaultMonitor(String(m.MonitorId));
        cfg.folder = m.Folder || '';
        cfg.intervalSec = Math.max(5, Number(m.IntervalSeconds) || 300);
        cfg.auto = m.AutoChange !== false;
        cfg.order = old.Randomize === false ? 'sequential' : 'random';
        cfg.fit = fit;
        cfg.current = m.LastImage || '';
        cfg.lastRect = m.Width ? { x: m.Left || 0, y: m.Top || 0, width: m.Width, height: m.Height } : null;
        data.monitors[cfg.id] = cfg;
      }
      data.migratedFrom = file;
      log.info('config: migrado de', file);
    } catch (err) {
      log.error('config: migração V5 falhou', err);
    }
  }

  monitor(id) {
    if (!this.data.monitors[id]) this.data.monitors[id] = defaultMonitor(id);
    return this.data.monitors[id];
  }

  get global() { return this.data.global; }

  updateGlobal(patch) {
    this.data.global = deepMerge(this.data.global, patch || {});
    this.save();
    return this.data.global;
  }

  updateMonitor(id, patch) {
    const m = this.monitor(id);
    Object.assign(m, patch || {});
    this.save();
    return m;
  }

  /** Per-picture settings: { depth: false } = 3D off, { cut: n } = cut variant, { look } = its own movement. */
  image(file) {
    return (file && this.data.images[imageKey(file)]) || {};
  }

  setImage(file, patch) {
    const key = imageKey(file);
    const next = Object.assign({}, this.data.images[key], patch);
    if (next.depth !== false) delete next.depth;
    if (!next.cut) delete next.cut;
    // Own look of this wallpaper (preset, movement, strength, speed).
    if (next.look && typeof next.look === 'object') {
      const l = {};
      for (const k of ['parallaxPreset', 'parallaxMotion']) if (typeof next.look[k] === 'string') l[k] = next.look[k];
      for (const k of ['parallaxStrength', 'parallaxSpeed']) if (Number.isFinite(next.look[k])) l[k] = next.look[k];
      if (Object.keys(l).length) next.look = l; else delete next.look;
    } else delete next.look;
    delete next.blink; // 1.9.0: the blinking was removed
    // Its music: a YouTube video picked by the user.
    if (next.music && typeof next.music === 'object' && /^[\w-]{11}$/.test(String(next.music.id || ''))) {
      next.music = { id: next.music.id, title: String(next.music.title || '').slice(0, 200), channel: String(next.music.channel || '').slice(0, 120), length: String(next.music.length || '').slice(0, 12) };
    } else delete next.music;
    if (typeof next.musicCat !== 'string' || !next.musicCat) delete next.musicCat; // id of a music category
    if (next.safe !== 'show' && next.safe !== 'hide') delete next.safe; // the user's own call for the safe mode
    if (!next.fix) delete next.fix; // when the cut was last corrected by hand
    if (Object.keys(next).length) this.data.images[key] = next; else delete this.data.images[key];
    this.save();
    return this.image(file);
  }

  forgetMonitor(id) {
    delete this.data.monitors[id];
    this.save();
  }

  save() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.saveNow(), 400);
  }

  saveNow() {
    clearTimeout(this._timer);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const json = JSON.stringify(this.data, null, 2);
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, json, 'utf8');
      if (fs.existsSync(this.file)) {
        try { fs.copyFileSync(this.file, this.file + '.bak'); } catch (_) { /* ignore */ }
      }
      fs.renameSync(tmp, this.file);
    } catch (err) {
      log.error('config: falha ao salvar', err);
    }
  }
}

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, patch) {
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  for (const [k, v] of Object.entries(patch || {})) {
    if (isPlainObject(v) && isPlainObject(out[k])) out[k] = deepMerge(out[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

module.exports = { ConfigStore, defaultMonitor, deepMerge };
