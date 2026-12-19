'use strict';
// LaMa core (runs inside the lama-worker utility process). Built-in AI eraser with LaMa (ONNX, 512×512), running on the GPU
// through DirectML (any DX12 GPU, no CUDA/Python/ComfyUI needed). The session is
// created on demand and released after a minute idle to give RAM/VRAM back.
const path = require('path');
const fs = require('fs');
const log = require('../log');

const SIZE = 512;
let session = null;
let sessionProvider = '';
let idleTimer = null;
let ort = null;

function modelPath() {
  if (process.env.CW_LAMA_MODEL) return process.env.CW_LAMA_MODEL;
  return require('../models').modelPath('lama.onnx');
}

async function getSession() {
  clearTimeout(idleTimer);
  if (!session) {
    ort = ort || require('onnxruntime-node');
    const providers = process.platform === 'win32' ? [['dml', 'cpu'], ['cpu']] : [['cpu']];
    let lastErr;
    for (const ep of providers) {
      try {
        session = await ort.InferenceSession.create(modelPath(), { executionProviders: ep, logSeverityLevel: 3, graphOptimizationLevel: 'all' });
        sessionProvider = ep[0];
        log.info('lama: sessão criada com', sessionProvider);
        break;
      } catch (err) { lastErr = err; log.warn('lama: provider falhou', ep[0], err.message); }
    }
    if (!session) throw lastErr || new Error('Não foi possível iniciar a IA.');
  }
  idleTimer = setTimeout(release, 60000);
  return session;
}

async function release() {
  clearTimeout(idleTimer);
  if (session) {
    try { await session.release(); } catch (_) { /* ignore */ }
    session = null;
    log.info('lama: sessão liberada (memória devolvida)');
  }
}

/** Runs LaMa on a 512×512 RGB crop. rgb: Buffer (512*512*3), mask: Buffer (512*512, >127 = fill). */
async function run512(rgb, mask) {
  const s = await getSession();
  const N = SIZE * SIZE;
  const img = new Float32Array(3 * N);
  const m = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const hole = mask[i] > 127;
    m[i] = hole ? 1 : 0;
    // Holes are zeroed so the model never copies what is underneath.
    img[i] = hole ? 0 : rgb[i * 3] / 255;
    img[N + i] = hole ? 0 : rgb[i * 3 + 1] / 255;
    img[2 * N + i] = hole ? 0 : rgb[i * 3 + 2] / 255;
  }
  const out = await s.run({
    image: new ort.Tensor('float32', img, [1, 3, SIZE, SIZE]),
    mask: new ort.Tensor('float32', m, [1, 1, SIZE, SIZE]),
  });
  const o = out.output.data;
  const res = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    res[i * 3] = clamp(o[i]);
    res[i * 3 + 1] = clamp(o[N + i]);
    res[i * 3 + 2] = clamp(o[2 * N + i]);
  }
  return res;
}

function clamp(v) { return v < 0 ? 0 : v > 255 ? 255 : Math.round(v); }

/**
 * Fills the masked area of `rgb` (W×H×3) in place, working in a context window
 * around each masked region so even 4K/8K images stay sharp outside the fill.
 */
async function fillRegion(sharp, rgb, W, H, maskFull, box, onStep, grow = 2.2) {
  // Context window: bbox grown so the hole is ~40% of the window, min 512 px.
  const bw = box.x1 - box.x0; const bh = box.y1 - box.y0;
  let side = Math.max(SIZE, Math.ceil(Math.max(bw, bh) * grow));
  side = Math.min(side, Math.max(W, H));
  const cx = (box.x0 + box.x1) / 2; const cy = (box.y0 + box.y1) / 2;
  let x0 = Math.round(cx - side / 2); let y0 = Math.round(cy - side / 2);
  const cw = Math.min(side, W); const ch = Math.min(side, H);
  x0 = Math.max(0, Math.min(W - cw, x0)); y0 = Math.max(0, Math.min(H - ch, y0));

  const crop = Buffer.alloc(cw * ch * 3);
  const cmask = Buffer.alloc(cw * ch);
  for (let y = 0; y < ch; y++) {
    rgb.copy(crop, y * cw * 3, ((y0 + y) * W + x0) * 3, ((y0 + y) * W + x0 + cw) * 3);
    maskFull.copy(cmask, y * cw, (y0 + y) * W + x0, (y0 + y) * W + x0 + cw);
  }
  const rgb512 = await sharp(crop, { raw: { width: cw, height: ch, channels: 3 } }).resize(SIZE, SIZE, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
  // Mask: grow a few pixels (covers anti-aliased watermark edges), then resize. libvips treats
  // black as the foreground, so it is `erode` that grows the white mask (`dilate` shrank it,
  // leaving the edge of what was painted over outside the fill).
  const grown = await sharp(cmask, { raw: { width: cw, height: ch, channels: 1 } }).erode(Math.max(2, Math.round(cw / 256))).extractChannel(0).raw().toBuffer();
  const m512 = await sharp(grown, { raw: { width: cw, height: ch, channels: 1 } }).resize(SIZE, SIZE, { fit: 'fill', kernel: 'nearest' }).extractChannel(0).raw().toBuffer();
  onStep && onStep();
  const out512 = await run512(rgb512, m512);
  const outCrop = await sharp(out512, { raw: { width: SIZE, height: SIZE, channels: 3 } }).resize(cw, ch, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
  // Feathered blend back (only where the grown mask is set).
  const feather = await sharp(grown, { raw: { width: cw, height: ch, channels: 1 } }).blur(Math.max(1, cw / 400)).extractChannel(0).raw().toBuffer();
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const a = feather[y * cw + x] / 255;
      if (a <= 0.002) continue;
      const di = ((y0 + y) * W + x0 + x) * 3; const si = (y * cw + x) * 3;
      for (let c = 0; c < 3; c++) rgb[di + c] = Math.round(rgb[di + c] * (1 - a) + outCrop[si + c] * a);
    }
  }
}

/** Finds bounding boxes of mask blobs (coarse grid flood fill). */
function maskBoxes(mask, W, H) {
  const G = 32; const gw = Math.ceil(W / G); const gh = Math.ceil(H / G);
  const cell = new Uint8Array(gw * gh);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mask[y * W + x] > 127) cell[((y / G) | 0) * gw + ((x / G) | 0)] = 1;
  const seen = new Uint8Array(gw * gh); const boxes = [];
  for (let i = 0; i < cell.length; i++) {
    if (!cell[i] || seen[i]) continue;
    const st = [i]; seen[i] = 1; let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    while (st.length) {
      const k = st.pop(); const cx = k % gw; const cy = (k / gw) | 0;
      x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const nx = cx + dx; const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const n = ny * gw + nx;
        if (cell[n] && !seen[n]) { seen[n] = 1; st.push(n); }
      }
    }
    boxes.push({ x0: x0 * G, y0: y0 * G, x1: Math.min(W, (x1 + 1) * G), y1: Math.min(H, (y1 + 1) * G) });
  }
  return boxes;
}

/**
 * Sharp fill for the Borracha. fillRegion squeezes the hole and its context into 512×512, so on
 * a 4K picture a 600 px watermark was rebuilt at a third of the resolution and came back
 * blurred. Here the hole is filled at the picture's own resolution, in 512 px tiles that walk
 * along it (watermarks are usually long and thin, so each tile still sees plenty of real
 * surroundings), each tile treating what earlier tiles rebuilt as known. Only where a tile
 * would be mostly hole (a big blob) does it fall back to the reduced-scale pass first, and the
 * native tiles then redraw the detail on top of that structure.
 */
async function fillRegionSharp(sharp, rgb, W, H, maskFull, box, onStep) {
  const bw = box.x1 - box.x0; const bh = box.y1 - box.y0;
  // Small enough to fit 1:1 with generous context: the normal pass is already native.
  if (Math.max(bw, bh) * 2.2 <= SIZE || W < SIZE || H < SIZE) return fillRegion(sharp, rgb, W, H, maskFull, box, onStep);
  // The hole, grown a little (anti-aliased watermark edges), inside this box only.
  const pad = 6;
  const bx0 = Math.max(0, box.x0 - pad); const by0 = Math.max(0, box.y0 - pad);
  const bx1 = Math.min(W, box.x1 + pad); const by1 = Math.min(H, box.y1 + pad);
  const hole = new Uint8Array(W * H); // 1 = still to fill
  let total = 0;
  for (let y = by0; y < by1; y++) {
    for (let x = bx0; x < bx1; x++) {
      let on = false;
      for (let dy = -2; dy <= 2 && !on; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= H) continue;
        for (let dx = -2; dx <= 2; dx++) { const xx = x + dx; if (xx >= 0 && xx < W && maskFull[yy * W + xx] > 127) { on = true; break; } }
      }
      if (on) { hole[y * W + x] = 1; total++; }
    }
  }
  if (!total) return;
  const T = SIZE; const STRIDE = 352; const MAXSHARE = 0.42;
  const tileStarts = (a0, a1, lim) => {
    const out = [];
    const lo = Math.max(0, Math.min(lim - T, a0 - 80)); const hi = Math.max(0, Math.min(lim - T, a1 + 80 - T));
    for (let v = lo; ; v += STRIDE) { const c = Math.min(v, hi); out.push(c); if (c >= hi) break; }
    return out;
  };
  const xs = tileStarts(bx0, bx1, W); const ys = tileStarts(by0, by1, H);
  const tileHole = (tx, ty) => { let n = 0; for (let y = ty; y < ty + T; y++) for (let x = tx; x < tx + T; x++) n += hole[y * W + x]; return n; };
  // A big blob: give it a structure first (reduced scale), then sharpen it with native tiles.
  const shares = [];
  for (const ty of ys) for (const tx of xs) shares.push(tileHole(tx, ty) / (T * T));
  const blob = Math.max(...shares) > MAXSHARE;
  let coarse = null;
  if (blob) {
    coarse = Buffer.from(rgb);
    const m = Buffer.alloc(W * H);
    for (let i = 0; i < m.length; i++) if (hole[i]) m[i] = 255;
    await fillRegion(sharp, coarse, W, H, m, box, onStep);
  }
  const tile = Buffer.alloc(T * T * 3); const tmask = Buffer.alloc(T * T);
  for (let pass = 0; pass < 3; pass++) {
    // Tiles with the most real surroundings first: their result becomes context for the rest.
    const todo = [];
    for (const ty of ys) for (const tx of xs) { const n = tileHole(tx, ty); if (n) todo.push({ tx, ty, n }); }
    if (!todo.length) break;
    todo.sort((a, b) => a.n - b.n);
    let progressed = false;
    for (const { tx, ty } of todo) {
      const n = tileHole(tx, ty);
      if (!n) continue;
      const share = n / (T * T);
      if (share > MAXSHARE && !coarse) continue; // wait for neighbours to give it context
      for (let y = 0; y < T; y++) {
        rgb.copy(tile, y * T * 3, ((ty + y) * W + tx) * 3, ((ty + y) * W + tx + T) * 3);
        for (let x = 0; x < T; x++) tmask[y * T + x] = hole[(ty + y) * W + tx + x] ? 255 : 0;
      }
      // Too much hole even for a native tile: only its outer ring of hole is redrawn now,
      // the middle keeps the coarse structure as known context.
      if (share > MAXSHARE && coarse) {
        const keep = Math.round(T * 0.18);
        for (let y = 0; y < T; y++) {
          for (let x = 0; x < T; x++) {
            const i = (ty + y) * W + tx + x;
            if (!hole[i]) continue;
            if (x > keep && x < T - keep && y > keep && y < T - keep) {
              tmask[y * T + x] = 0; const c = i * 3; tile[(y * T + x) * 3] = coarse[c]; tile[(y * T + x) * 3 + 1] = coarse[c + 1]; tile[(y * T + x) * 3 + 2] = coarse[c + 2];
            }
          }
        }
      }
      onStep && onStep();
      const out = await run512(tile, tmask);
      // Pixels near a tile edge (not the picture's edge) saw context on one side only: they are
      // written only if no later tile will cover them better.
      const edge = 40;
      for (let y = 0; y < T; y++) {
        for (let x = 0; x < T; x++) {
          if (!tmask[y * T + x]) continue;
          const nearX = (x < edge && tx > 0) || (x >= T - edge && tx + T < W);
          const nearY = (y < edge && ty > 0) || (y >= T - edge && ty + T < H);
          const i = (ty + y) * W + tx + x;
          if ((nearX || nearY) && pass < 2) {
            const gx = tx + x; const gy = ty + y;
            const covered = xs.some((ox) => ox !== tx && gx >= ox + edge && gx < ox + T - edge) || ys.some((oy) => oy !== ty && gy >= oy + edge && gy < oy + T - edge);
            if (covered) continue;
          }
          const s3 = (y * T + x) * 3; const d3 = i * 3;
          rgb[d3] = out[s3]; rgb[d3 + 1] = out[s3 + 1]; rgb[d3 + 2] = out[s3 + 2];
          hole[i] = 0;
          progressed = true;
        }
      }
    }
    if (!progressed) break;
  }
  // Anything left (no tile could see enough around it): the reduced-scale pass.
  let left = 0; const m = Buffer.alloc(W * H);
  for (let i = 0; i < hole.length; i++) if (hole[i]) { m[i] = 255; left++; }
  if (left) {
    if (coarse) { for (let i = 0; i < hole.length; i++) if (hole[i]) { const c = i * 3; rgb[c] = coarse[c]; rgb[c + 1] = coarse[c + 1]; rgb[c + 2] = coarse[c + 2]; } }
    else await fillRegion(sharp, rgb, W, H, m, box, onStep);
  }
}

/** Erase: imageFile + maskPng (white = remove, same size) → outFile (PNG). */
async function erase(imageFile, maskPng, outFile, onProgress) {
  const sharp = require('../img');
  const { data: rgb, info } = await sharp(imageFile, { limitInputPixels: false }).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width; const H = info.height;
  const mask = await sharp(maskPng).resize(W, H, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
  const boxes = maskBoxes(mask, W, H);
  if (!boxes.length) throw new Error('Pinte por cima do que quer apagar.');
  let done = 0;
  for (const b of boxes) {
    await (process.env.CW_LAMA_OLD ? fillRegion : fillRegionSharp)(sharp, rgb, W, H, mask, b, () => onProgress && onProgress(done / boxes.length));
    done++;
  }
  await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 3 }).toFile(outFile);
  return { width: W, height: H, regions: boxes.length, provider: sessionProvider };
}

module.exports = { erase, release, maskBoxes, fillRegion, fillRegionSharp, modelPath, exists: () => fs.existsSync(modelPath()) };
