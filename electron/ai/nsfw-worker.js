'use strict';
// Utility process hosting onnxruntime + the nudity classifier. It only exists while pictures
// are being checked: when it exits, the runtime and the model leave RAM.
const core = require('./nsfw-core');

process.parentPort.on('message', async (e) => {
  const { id, image, model } = e.data || {};
  try {
    const result = await core.classify(model, image);
    process.parentPort.postMessage({ id, ok: true, result });
  } catch (err) {
    process.parentPort.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
});
