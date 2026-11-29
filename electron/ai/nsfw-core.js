'use strict';
// Content check for the "Modo seguro": Freepik's nsfw_image_detector (EVA02, MIT) grades a
// picture in four levels — neutral, low (suggestive), medium (sexualized), high (explicit) —
// so the safe mode can hide either sexualized pictures or only explicit nudity.
// It runs on the CPU with half the cores, so the desktop stays smooth while a folder is checked.
const SIDE = 448; // network input
const MEAN = [0.48145466, 0.4578275, 0.40821073]; // CLIP normalisation (the model's timm config)
const STD = [0.26862954, 0.26130258, 0.27577711];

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
    // Half the cores (2 to 6): the first check of a big collection finishes sooner, the desktop stays smooth.
    intraOpNumThreads: Math.max(2, Math.min(6, Math.floor((require('os').cpus().length || 4) / 2))),
    interOpNumThreads: 1,
  });
  sessionFile = modelFile;
  return session;
}

/** Picture → NCHW float32, stretched to 448×448 (bicubic) and normalised. */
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
    for (let c = 0; c < 3; c++) out[c * n + i] = (rgb[s + c] / 255 - MEAN[c]) / STD[c];
  }
  return out;
}

/** → { probs: [neutral, low, medium, high] (0..1, sum 1), ms } */
async function classify(modelFile, file) {
  const t0 = Date.now();
  const sharp = require('../img');
  const sess = await open(modelFile);
  const data = await pixels(sharp, file);
  const res = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', data, [1, 3, SIDE, SIDE]) });
  const logits = Array.from(res[sess.outputNames[0]].data, Number);
  const m = Math.max(...logits);
  const ex = logits.map((v) => Math.exp(v - m));
  const sum = ex.reduce((a, b) => a + b, 0);
  return { probs: ex.map((v) => v / sum), ms: Date.now() - t0 };
}

module.exports = { classify, SIDE };
