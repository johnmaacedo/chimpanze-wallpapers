'use strict';
// Utility process hosting onnxruntime + the nudity classifier. It only exists while pictures
// are being checked: when it exits, the runtime and the model leave RAM.
// Below-normal priority: the wallpapers, the window and games always come first; the check
// uses the time the CPU would otherwise spend idle.
try { const os = require('os'); os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) { /* not allowed */ }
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
