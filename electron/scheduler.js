'use strict';
// Per-monitor rotation: one 1 s ticker drives every monitor independently.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const library = require('./library');
const { mediaUrl } = require('./protocol');
const log = require('./log');
const depth = require('./ai/depth');
const nsfw = require('./ai/nsfw');

const CATALOG = require('./transitions.json');
const TRANSITIONS = CATALOG.list.map((t) => t.id);
const SOFT = CATALOG.list.filter((t) => t.cat === 'soft' || t.cat === 'motion').map((t) => t.id);
const PAR_STYLES = ['orbit', 'walk', 'travel', 'dolly', 'float', 'breathe', 'sway'];
const PAR_PRESETS = ['auto', 'anime', 'landscape', 'real', 'custom'];
const clampNum = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
const EASINGS = ['easeInOutCubic', 'easeInOutQuint', 'easeOutExpo', 'easeInOutSine', 'easeOutBack', 'linear', 'easeOutQuart', 'easeInOutExpo', 'spring', 'springBounce', 'apple'];

/** Random pick that honours the user's "use in random" switches and avoids repeating the last one. */
function pickRandom(pool, off, last) {
  let list = pool.filter((t) => !(off || []).includes(t));
  if (!list.length) list = pool;
  if (list.length > 1 && last) list = list.filter((t) => t !== last);
  return list[Math.floor(Math.random() * list.length)];
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

class Scheduler extends EventEmitter {
  constructor({ config, monitors, hosts, platform }) {
    super();
    this.config = config;
    this.monitors = monitors;
    this.hosts = hosts;
    this.platform = platform;
    this.state = new Map(); // id -> { nextAt, bag, history, busy, occluded }
    this.globalPaused = false;
    this._timer = null;
  }

  st(id) {
    if (!this.state.has(id)) this.state.set(id, { nextAt: 0, bag: [], bagFolder: '', history: [], busy: false, occluded: false, error: '' });
    return this.state.get(id);
  }

  start() {
    this._timer = setInterval(() => this.tick(), 1000);
  }

  stop() { clearInterval(this._timer); }

  /** Called when a monitor becomes online (startup, hot-plug). */
  async activate(mon) {
    const cfg = this.config.monitor(mon.id);
    cfg.name = mon.name;
    cfg.lastSeen = Date.now();
    cfg.lastRect = mon.rect;
    const s = this.st(mon.id);
    const host = this.hosts.get(mon.id);
    if (host) host.setSettings(this.rendererSettings(cfg));
    // Restore what was on screen, else start from the current Windows wallpaper.
    let item = cfg.fixed || cfg.current;
    if (item && !fs.existsSync(item)) item = '';
    if (item && cfg.folder && !(await this.allowed(item))) item = ''; // modo seguro: pick a safe one instead
    if (!item && cfg.folder) {
      await this.next(mon.id, { instant: true });
    } else if (item) {
      this.display(mon.id, item, { instant: true });
    } else {
      let winWp = '';
      try { winWp = this.platform.getWindowsWallpaper(mon.id); } catch (_) { /* ignore */ }
      if (winWp && fs.existsSync(winWp)) this.display(mon.id, winWp, { instant: true, keepCurrent: true });
    }
    this.reschedule(mon.id);
    this.emitState();
  }

  /** Settings for a monitor's renderer; the wallpaper on it may bring its own look (config.images[..].look). */
  rendererSettings(cfg, file) {
    const g0 = this.config.global;
    const shown = file || cfg.fixed || cfg.current;
    const own = shown ? this.config.image(shown) : {};
    const g = own.look ? Object.assign({}, g0, own.look) : g0;
    const out = this.rendererSettings0(cfg, g);
    out.parallax = !!shown && this.depthFor(shown);
    return out;
  }

  rendererSettings0(cfg, g) {
    return {
      fit: cfg.fit || 'cover',
      kenBurns: !!cfg.kenBurns && !g.reduceMotion,
      intensity: Number(g.transitionIntensity) || 1,
      parallaxStrength: clampNum(g.parallaxStrength, 0.1, 3, 1),
      parallaxSpeed: clampNum(g.parallaxSpeed, 0.1, 4, 1),
      parallaxStyle: PAR_STYLES.includes(g.parallaxStyle) ? g.parallaxStyle : 'orbit',
      parallaxPreset: PAR_PRESETS.includes(g.parallaxPreset) ? g.parallaxPreset : 'auto',
      parallaxMotion: g.parallaxMotion === 'auto' || PAR_STYLES.includes(g.parallaxMotion) ? g.parallaxMotion : 'auto',
      parallaxDolly: clampNum(g.parallaxDolly, 0, 3, 1),
      parallaxFocus: clampNum(g.parallaxFocus, 0, 1, 0.35),
      parallaxBlur: clampNum(g.parallaxBlur, 0, 1, 0.2),
      parallaxMouse: g.parallaxMouse !== false,
    };
  }

  /** The 3D can run at all (model installed, motion not reduced). */
  depthAvail() {
    return !this.config.global.reduceMotion && depth.exists();
  }

  /** The global switch "Profundidade 3D em todos os wallpapers" (off by default). */
  parallaxOn() {
    return !!this.config.global.parallax && this.depthAvail();
  }

  /**
   * Is this picture shown in 3D? Off unless the user asked for it: either for every wallpaper
   * (global switch) or for this one picture (config.images[..].depth === true). A picture can
   * also be excluded with depth === false while the global switch is on.
   */
  depthFor(file) {
    if (!file || !this.depthAvail()) return false;
    const o = this.config.image(file);
    return o.depth === true || (!!this.config.global.parallax && o.depth !== false);
  }

  /** Some picture may need depth maps (the global switch, or one picture switched on). */
  depthOn() {
    if (!this.depthAvail()) return false;
    if (this.config.global.parallax) return true;
    return Object.values(this.config.data.images || {}).some((o) => o && o.depth === true);
  }

  /** A monitor is showing a picture in 3D right now (the mouse is only followed then). */
  anyDepthShown() {
    return this.monitors.monitors.some((m) => {
      const c = this.config.monitor(m.id);
      return this.hosts.get(m.id) && this.depthFor(c.fixed || c.current);
    });
  }

  /** Per-picture choices: whether it is in 3D, and which cut variant it uses. */
  imgDepth(file) {
    const o = this.config.image(file);
    return { off: !this.depthFor(file), cut: o.cut || 0 };
  }

  /** The picture needs no depth map at all (not in 3D). */
  noDepthFor(file) {
    return !this.depthFor(file);
  }

  /** The file actually put on screen for a picture (4K or edited version). */
  shownFor(file) {
    const g = this.config.global;
    return g.preferUpscaled ? library.bestVersion(file) : (library.editedPathFor(file) || file);
  }

  /** Monitors whose current picture is `file`. */
  monitorsShowing(file) {
    const key = path.resolve(String(file)).toLowerCase();
    return this.monitors.monitors.filter((m) => {
      const c = this.config.monitor(m.id).current;
      return c && path.resolve(c).toLowerCase() === key && this.hosts.get(m.id);
    });
  }

  /** Shows `file` again (no transition) wherever it is on screen, with its new depth choices. */
  redisplayFile(file) {
    for (const m of this.monitorsShowing(file)) this.display(m.id, this.config.monitor(m.id).current, { keepCurrent: true, instant: true });
  }

  /** "Refazer recorte": makes the depth with another cut variant, then puts it on screen. */
  async recut(file, variant) {
    if (!depth.exists()) throw new Error('Falta o modelo de profundidade.');
    await depth.get(this.shownFor(file), variant);
    this.config.setImage(file, { cut: variant });
    this.redisplayFile(file);
  }

  /** Sends a depth map to a monitor once it is ready (if the picture is still the one shown). */
  lateDepth(id, file, tok, url, variant = 0) {
    depth.get(file, variant).then((r) => {
      const s = this.st(id);
      const host = this.hosts.get(id);
      if (tok !== s.showToken || !host || !this.depthAvail()) return;
      host.depth({ url, depthUrl: mediaUrl(r.depth), plateUrl: mediaUrl(r.plate), analysis: r.analysis });
    }).catch((err) => {
      if (!this._depthWarned) { this._depthWarned = true; log.warn('depth: não consegui gerar o mapa', err.message); }
    });
  }

  /** Parallax switched on: give every monitor showing a picture its depth map. */
  refreshDepth() {
    if (!this.depthOn()) return;
    for (const mon of this.monitors.monitors) {
      const host = this.hosts.get(mon.id);
      const last = host && host.lastShow;
      if (!last || last.type !== 'image' || last.depthUrl || !last.path) continue;
      const src = last.src || last.path;
      if (this.noDepthFor(src)) continue;
      this.lateDepth(mon.id, last.path, this.st(mon.id).showToken, last.url, this.imgDepth(src).cut);
    }
  }

  /** Prepares the depth map of the picture that comes next, so it arrives with parallax. */
  async prefetchDepth(id) {
    if (!this.depthOn()) return;
    try {
      const cfg = this.config.monitor(id);
      const s = this.st(id);
      if (!cfg.folder || cfg.fixed) return;
      let nextFile = null;
      if (cfg.order === 'sequential') {
        const items = await library.listMedia(cfg.folder, { includeSubfolders: cfg.includeSubfolders });
        const paths = items.map((i) => i.path);
        const idx = paths.indexOf(cfg.current);
        nextFile = paths[(idx + 1) % paths.length];
      } else {
        nextFile = s.bag[0];
      }
      if (!nextFile || library.mediaType(nextFile) !== 'image' || this.noDepthFor(nextFile)) return;
      await depth.get(this.shownFor(nextFile), this.imgDepth(nextFile).cut);
    } catch (_) { /* best effort */ }
  }

  // --- Modo seguro -------------------------------------------------------------

  /** Safe mode is on and can work (the detector is installed). */
  safeOn() {
    return !!this.config.global.safeMode && nsfw.exists();
  }

  /** May `file` be put on screen? (checks it now if it was never checked; only with the safe mode on). */
  async allowed(file) {
    if (!this.safeOn() || !file) return true;
    const own = this.config.image(file).safe;
    if (own === 'show') return true;
    if (own === 'hide') return false;
    if (!nsfw.checkable(file)) return true;
    await nsfw.score(file);
    return nsfw.verdict(file, this.config.global.safeModeLevel, own) !== 'hidden';
  }

  /**
   * Safe mode switched on (or its sensitivity changed): monitors showing a hidden picture move
   * on to a safe one. Switched off: pinned monitors get their own picture back.
   * → number of monitors that changed.
   */
  async enforceSafe() {
    let changed = 0;
    for (const mon of this.monitors.monitors) {
      const cfg = this.config.monitor(mon.id);
      if (!this.hosts.get(mon.id)) continue;
      if (!this.safeOn()) {
        if (cfg.fixed && cfg.current !== cfg.fixed && fs.existsSync(cfg.fixed)) { this.display(mon.id, cfg.fixed, { instant: false }); changed++; }
        continue;
      }
      const cur = cfg.current || cfg.fixed;
      if (!cur || await this.allowed(cur)) continue;
      if (!cfg.folder) { log.warn('modo seguro: monitor sem pasta mostrando imagem escondida', mon.id); continue; }
      // A pinned picture stays pinned (it comes back when the safe mode is switched off).
      try { await this.next(mon.id); changed++; } catch (err) { log.warn('modo seguro:', err.message); }
    }
    return changed;
  }

  reschedule(id) {
    const cfg = this.config.monitor(id);
    const s = this.st(id);
    s.nextAt = cfg.auto && !cfg.fixed && cfg.folder ? Date.now() + Math.max(5, cfg.intervalSec) * 1000 : 0;
  }

  tick() {
    const now = Date.now();
    for (const mon of this.monitors.monitors) {
      const cfg = this.config.monitor(mon.id);
      const s = this.st(mon.id);
      if (this.globalPaused || !cfg.enabled || !cfg.auto || cfg.fixed || !cfg.folder) continue;
      if (!s.nextAt) { this.reschedule(mon.id); continue; }
      if (now >= s.nextAt && !s.busy) {
        // Don't animate behind a fullscreen game; try again a bit later.
        if (s.occluded) { s.nextAt = now + 5000; continue; }
        this.next(mon.id).catch((err) => log.error('scheduler: troca automática', err));
      }
    }
    // The UI counts down on its own: only send the state when something in it changed.
    const snap = this.snapshot();
    const sig = JSON.stringify(snap.monitors) + snap.globalPaused;
    if (sig !== this._lastTick) { this._lastTick = sig; this.emit('tick', snap); }
  }

  async pickNext(id, dir = 1) {
    const cfg = this.config.monitor(id);
    const s = this.st(id);
    const items = await library.listMedia(cfg.folder, { includeSubfolders: cfg.includeSubfolders });
    if (!items.length) throw new Error('A pasta deste monitor não tem imagens ou vídeos suportados.');
    const paths = items.map((i) => i.path);
    const safe = this.safeOn();
    if (safe) nsfw.scanFiles(paths).catch(() => {}); // the rest of the folder is checked in the background
    const hiddenAll = () => new Error('Todos os wallpapers desta pasta estão escondidos pelo modo seguro.');
    if (cfg.order === 'sequential') {
      let idx = paths.indexOf(cfg.current);
      for (let n = 0; n < paths.length; n++) {
        idx = idx < 0 ? (dir > 0 ? 0 : paths.length - 1) : (idx + dir + paths.length) % paths.length;
        if (!safe || await this.allowed(paths[idx])) return paths[idx];
      }
      throw hiddenAll();
    }
    // Random without repeats until every item has been shown ("shuffle bag").
    const setNow = new Set(paths);
    s.bag = s.bag.filter((p) => setNow.has(p));
    for (let n = 0, refills = 0; n <= 2 * paths.length && refills < 2; n++) {
      if (s.bagFolder !== cfg.folder || !s.bag.length) {
        s.bagFolder = cfg.folder;
        s.bag = shuffle(paths.slice());
        if (s.bag.length > 1 && s.bag[0] === cfg.current) s.bag.push(s.bag.shift());
        refills++;
      }
      const cand = s.bag.shift();
      if (!safe || await this.allowed(cand)) return cand;
    }
    throw hiddenAll();
  }

  async next(id, opts = {}) {
    const s = this.st(id);
    if (s.busy) return null;
    s.busy = true;
    try {
      const item = await this.pickNext(id, 1);
      this.display(id, item, opts);
      s.error = '';
      return item;
    } catch (err) {
      s.error = err.message;
      this.emit('error', { id, message: err.message });
      throw err;
    } finally {
      s.busy = false;
      this.reschedule(id);
      this.emitState();
    }
  }

  async prev(id) {
    const s = this.st(id);
    const cfg = this.config.monitor(id);
    // history holds previously displayed items (most recent last, excluding current)
    let item = null;
    while (s.history.length) {
      const cand = s.history.pop();
      if (cand !== cfg.current && fs.existsSync(cand) && await this.allowed(cand)) { item = cand; break; }
    }
    if (!item) {
      if (cfg.order === 'sequential' && cfg.folder) item = await this.pickNext(id, -1);
      else return null;
    }
    this.display(id, item, { noHistory: true });
    this.reschedule(id);
    this.emitState();
    return item;
  }

  /** Puts a specific file on a monitor (used by gallery "Aplicar"). */
  apply(id, file, { fix = false } = {}) {
    const cfg = this.config.monitor(id);
    if (fix) cfg.fixed = file;
    else if (cfg.fixed) cfg.fixed = '';
    this.display(id, file, {});
    this.reschedule(id);
    this.config.save();
    this.emitState();
  }

  display(id, file, opts = {}) {
    const cfg = this.config.monitor(id);
    const g = this.config.global;
    const s = this.st(id);
    let shown = file;
    const type = library.mediaType(file);
    if (type === 'image') shown = g.preferUpscaled ? library.bestVersion(file) : (library.editedPathFor(file) || file);
    if (!opts.keepCurrent) {
      if (cfg.current && cfg.current !== file && !opts.noHistory) {
        s.history.push(cfg.current);
        if (s.history.length > 50) s.history.shift();
      }
      cfg.current = file;
      this.config.save();
    }
    let transition = cfg.transition === 'inherit' ? g.defaultTransition : cfg.transition;
    if (!transition || transition === 'random' || transition === 'randomSoft' || !TRANSITIONS.includes(transition)) {
      transition = pickRandom(transition === 'randomSoft' ? SOFT : TRANSITIONS, g.transitionsOff, s.lastTransition);
    }
    s.lastTransition = transition;
    let easing = cfg.easing === 'inherit' ? g.easing : cfg.easing;
    if (!EASINGS.includes(easing)) easing = 'easeInOutCubic';
    const duration = g.reduceMotion ? 450 : (cfg.transitionMs || g.transitionMs || 1600);
    const io = this.imgDepth(file);
    const msg = {
      url: mediaUrl(shown),
      path: shown,
      src: file,
      parOff: io.off,
      type,
      transition: g.reduceMotion ? 'fade' : transition,
      duration,
      easing,
      instant: !!opts.instant,
    };
    const tok = s.showToken = (s.showToken || 0) + 1;
    const send = (d) => {
      const host = this.hosts.get(id);
      if (tok !== s.showToken || !host) return;
      host.setSettings(this.rendererSettings(cfg, file));
      host.show(d ? Object.assign({ depthUrl: mediaUrl(d.depth), plateUrl: mediaUrl(d.plate), analysis: d.analysis }, msg) : msg);
    };
    if (type === 'image' && this.depthFor(file)) {
      const ready = depth.cached(shown, io.cut);
      if (ready) send(ready);
      else if (opts.instant) { send(null); this.lateDepth(id, shown, tok, msg.url, io.cut); }
      else {
        // A new picture waits a moment for its depth so it arrives already in 3D;
        // if that takes too long it shows flat and the depth fades in later.
        let timer;
        Promise.race([depth.get(shown, io.cut), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), 4500); })])
          .then((d) => { clearTimeout(timer); send(d); }, () => { clearTimeout(timer); send(null); this.lateDepth(id, shown, tok, msg.url, io.cut); });
      }
      setTimeout(() => this.prefetchDepth(id), duration + 2500);
    } else {
      send(null);
    }
    if (g.syncWindows === 'always' && type === 'image') {
      setTimeout(() => this.syncWindowsWallpaper(id, shown), duration + 400);
    }
    this.emit('displayed', { id, file, shown, transition });
  }

  syncWindowsWallpaper(id, file) {
    try {
      this.platform.setWindowsWallpaper(id, path.resolve(file));
    } catch (err) {
      log.warn('scheduler: não consegui sincronizar o wallpaper do Windows', err.message);
    }
  }

  /** On exit: leave the last static image as the official Windows wallpaper. */
  syncAllForExit() {
    if (this.config.global.syncWindows === 'never') return;
    for (const mon of this.monitors.monitors) {
      const cfg = this.config.monitor(mon.id);
      const file = cfg.current;
      if (!file || library.mediaType(file) !== 'image' || !fs.existsSync(file)) continue;
      const shown = this.config.global.preferUpscaled ? library.bestVersion(file) : (library.editedPathFor(file) || file);
      this.syncWindowsWallpaper(mon.id, shown);
    }
  }

  setOccluded(id, occluded) {
    const s = this.st(id);
    if (s.occluded === occluded) return;
    s.occluded = occluded;
    const host = this.hosts.get(id);
    if (host) host.setPaused(occluded || this.globalPaused);
    this.emitState();
  }

  setGlobalPaused(p) {
    this.globalPaused = !!p;
    for (const mon of this.monitors.monitors) {
      const host = this.hosts.get(mon.id);
      if (host) host.setPaused(this.globalPaused || this.st(mon.id).occluded);
      if (!p) this.reschedule(mon.id);
    }
    this.emitState();
  }

  snapshot() {
    const out = {};
    for (const [id, s] of this.state) {
      out[id] = { nextAt: s.nextAt, occluded: s.occluded, error: s.error, busy: s.busy, historySize: s.history.length };
    }
    return { monitors: out, globalPaused: this.globalPaused, now: Date.now() };
  }

  emitState() { this.emit('state', this.snapshot()); }
}

module.exports = { Scheduler, TRANSITIONS, EASINGS };
