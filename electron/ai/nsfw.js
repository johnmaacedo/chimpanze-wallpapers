'use strict';
// "Modo seguro": finds wallpapers with explicit nudity so they can be left out of the lists
// and of the rotation. Each picture is checked once (in a utility process that closes when
// idle) and the answer is kept in a small JSON cache, keyed by the file's path, size and
// date: lists and the rotation only read that cache, so they stay instant.
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');
const { app, utilityProcess } = require('electron');
const log = require('../log');

const MODEL = 'nsfw-vit-base-int8.onnx';
const VERSION = 1; // bump when the model or the recipe changes (old answers are dropped)
const IDLE_MS = 30000;
const MAX_CACHE = 60000; // answers kept (a few bytes each)
/** Sensitivity → how sure the model must be before a picture is hidden. */
const LEVELS = { strict: 0.5, normal: 0.75, relaxed: 0.9 };

const modelPath = () => require('../models').modelPath(MODEL);
const exists = () => fs.existsSync(modelPath());
const cacheFile = () => path.join(app.getPath('userData'), 'nsfw-cache.json');

const events = new EventEmitter();
let cache = null; // key -> score (0..1), or -1 when the picture could not be read
let dirty = false;
let saveTimer = null;

function load() {
  if (cache) return cache;
  cache = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    if (raw && raw.v === VERSION && raw.items && typeof raw.items === 'object') {
      for (const [k, v] of Object.entries(raw.items)) if (typeof v === 'number') cache.set(k, v);
    }
  } catch (_) { /* nothing cached yet */ }
  return cache;
}

function save() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(saveNow, 3000);
}
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!dirty || !cache) return;
  dirty = false;
  try {
    // Oldest answers go first when the cache is full (Map keeps insertion order).
    while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    fs.mkdirSync(path.dirname(cacheFile()), { recursive: true });
    const tmp = cacheFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: VERSION, items: Object.fromEntries(cache) }), 'utf8');
    fs.renameSync(tmp, cacheFile());
  } catch (err) { log.warn('modo seguro: não consegui salvar o cache', err.message); }
}

function keyFor(file) {
  let st;
  try { st = fs.statSync(file); } catch (_) { return null; }
  return `${path.resolve(file).toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`;
}

const checkable = (file) => /\.(jpe?g|jfif|png|webp|bmp|avif|gif)$/i.test(String(file || ''));

/** Score already known for `file` (no work): 0..1, -1 (unreadable) or undefined (not checked yet). */
function cached(file) {
  const k = keyFor(file);
  return k ? load().get(k) : undefined;
}

// --- worker ---------------------------------------------------------------------
let child = null;
let idleTimer = null;
let seq = 0;
const pending = new Map();

function start() {
  if (child) return child;
  const c = utilityProcess.fork(path.join(__dirname, 'nsfw-worker.js'), [], { serviceName: 'Chimpanze Wallpapers Modo seguro', stdio: 'ignore' });
  child = c;
  c.on('message', (m) => {
    const p = pending.get(m && m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
    armIdle();
  });
  c.on('exit', (code) => {
    if (child === c) child = null;
    for (const [id, p] of pending) { p.reject(new Error(`O processo do modo seguro terminou (código ${code}).`)); pending.delete(id); }
  });
  return c;
}
function armIdle() {
  clearTimeout(idleTimer);
  if (pending.size || queue.length) return;
  idleTimer = setTimeout(release, IDLE_MS);
}
function release() {
  clearTimeout(idleTimer);
  if (child && !pending.size) { try { child.kill(); } catch (_) { /* ignore */ } child = null; }
  saveNow();
}
function runInWorker(image) {
  clearTimeout(idleTimer);
  const c = start();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    c.postMessage({ id, image, model: modelPath() });
  });
}

// --- queue: one picture at a time; what the rotation needs now jumps ahead of the background scan
const queue = []; // { file, key, waiters: [resolve] }
const queued = new Map(); // key -> entry
let busy = false;
const scan = { total: 0, done: 0 };
let sinceRefresh = 0;

function enqueue(file, urgent) {
  const key = keyFor(file);
  if (!key) return Promise.resolve(undefined);
  const known = load().get(key);
  if (known !== undefined) return Promise.resolve(known);
  if (!exists()) return Promise.resolve(undefined);
  let e = queued.get(key);
  if (!e) {
    e = { file, key, waiters: [], bg: !urgent };
    queued.set(key, e);
    if (urgent) queue.unshift(e); else { queue.push(e); scan.total++; }
  } else if (urgent && e.bg) {
    // Already waiting in the background scan: move it to the front.
    const i = queue.indexOf(e);
    if (i > 0) { queue.splice(i, 1); queue.unshift(e); }
  }
  const p = new Promise((resolve) => e.waiters.push(resolve));
  pump();
  return p;
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const e = queue.shift();
      let score;
      try {
        const r = await runInWorker(e.file);
        score = Math.round(r.score * 1000) / 1000;
        if (score >= 0.5) log.info('modo seguro:', path.basename(e.file), `nudez ${Math.round(score * 100)}%`, `${r.ms} ms`);
      } catch (err) {
        if (!exists()) { score = undefined; } else {
          score = -1;
          log.warn('modo seguro: não consegui verificar', path.basename(e.file), err.message);
        }
      }
      if (score !== undefined) { load().set(e.key, score); save(); }
      queued.delete(e.key);
      if (e.bg) scan.done++;
      if (!queue.length) { scan.total = 0; scan.done = 0; } // background check finished
      for (const w of e.waiters) w(score);
      events.emit('scored', { file: e.file, score });
      if (++sinceRefresh >= 24 || !queue.length) { sinceRefresh = 0; events.emit('progress', status()); }
    }
  } finally {
    busy = false;
    armIdle();
  }
}

/** Score of a picture, checking it now if needed (ahead of the background scan). */
function score(file) {
  if (!checkable(file)) return Promise.resolve(undefined);
  return enqueue(file, true);
}

/** Checks every not-yet-checked picture of a list in the background. */
function scanFiles(files) {
  if (!exists()) return 0;
  let n = 0;
  for (const f of files) {
    if (!checkable(f) || cached(f) !== undefined) continue;
    enqueue(f, false);
    n++;
  }
  if (n) events.emit('progress', status());
  return n;
}

function status() {
  return { installed: exists(), scanning: scan.total ? { done: scan.done, total: scan.total } : null };
}

/**
 * What the safe mode does with a picture, given the settings and the user's own choice for it:
 * 'ok' (shown), 'hidden' (explicit), 'pending' (not checked yet).
 * override: 'show' | 'hide' from config.images[..].safe.
 */
function verdict(file, level, override) {
  if (override === 'hide') return 'hidden';
  if (override === 'show' || !checkable(file)) return 'ok';
  const s = cached(file);
  if (s === undefined) return exists() ? 'pending' : 'ok';
  if (s < 0) return 'ok';
  return s >= (LEVELS[level] || LEVELS.normal) ? 'hidden' : 'ok';
}

module.exports = { MODEL, LEVELS, exists, cached, score, scanFiles, verdict, status, checkable, release, saveNow, events };
