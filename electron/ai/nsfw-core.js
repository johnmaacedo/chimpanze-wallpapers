'use strict';
// Nudity check for the "Modo seguro": a ViT image classifier (AdamCodd/vit-base-nsfw-detector,
// Apache-2.0, trained on photos and drawings) answers how likely a picture is explicit.
// It runs on the CPU with only a couple of threads, so the desktop stays smooth while a
// folder is being checked in the background.
const SIDE = 384; // network input (ViT-base patch16 384)

let ort = null;
let session = null;
let sessionFile = '';

async function open(modelFile) {
  if (session && sessionFile === modelFile) return session;
  ort = ort || require('onnxruntime-node');
  session = await ort.InferenceSession.create(modelFile, {
    executionProviders: ['cpu'],
    logSeverityLevel: 3,
    graphOptimizationLevel: 'all',
    intraOpNumThreads: 2,
    interOpNumThreads: 1,
  });
  sessionFile = modelFile;
  return session;
}

/** Picture → NCHW float32, resized to 384×384 and normalised to -1..1 (mean 0.5, std 0.5). */
async function pixels(sharp, file) {
  const rgb = await sharp(file, { animated: false, limitInputPixels: false, failOn: 'none' })
    .rotate()
    .removeAlpha()
    .resize(SIDE, SIDE, { fit: 'fill', kernel: 'cubic' })
    .raw()
    .toBuffer();
  const n = SIDE * SIDE;
  const out = new Float32Array(3 * n);
  for (let i = 0, s = 0; i < n; i++, s += 3) {
    out[i] = rgb[s] / 127.5 - 1;
    out[n + i] = rgb[s + 1] / 127.5 - 1;
    out[2 * n + i] = rgb[s + 2] / 127.5 - 1;
  }
  return out;
}

/** → { score (0..1, chance of explicit nudity), ms } */
async function classify(modelFile, file) {
  const t0 = Date.now();
  const sharp = require('../img');
  const sess = await open(modelFile);
  const data = await pixels(sharp, file);
  const input = sess.inputNames[0];
  const res = await sess.run({ [input]: new ort.Tensor('float32', data, [1, 3, SIDE, SIDE]) });
  const logits = res[sess.outputNames[0]].data; // [sfw, nsfw]
  const a = Number(logits[0]); const b = Number(logits[1]);
  const m = Math.max(a, b);
  const ea = Math.exp(a - m); const eb = Math.exp(b - m);
  return { score: eb / (ea + eb), ms: Date.now() - t0 };
}

module.exports = { classify, SIDE };
