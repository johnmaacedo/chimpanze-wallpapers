'use strict';
// Utility process hosting onnxruntime + Depth Anything. It only exists while depth
// maps are being made: when it exits, the runtime and the model leave RAM/VRAM.
// Below-normal priority: making a depth map never makes the desktop or a game stutter.
try { const os = require('os'); os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) { /* not allowed */ }
const core = require('./depth-core');

process.parentPort.on('message', async (e) => {
  const { id, image, out, variant, fix } = e.data || {};
  try {
    const result = await core.estimate(image, out, variant || 0, fix || null);
    process.parentPort.postMessage({ id, ok: true, result });
  } catch (err) {
    process.parentPort.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
});
