// For voice-bench.html: one voice model per worker, to time several working side by side.
import { load, synth } from '../src/voice/kokoro.js';
self.onmessage = async ({ data: m }) => {
  await load({ threads: m.threads });
  if (m.warm) { await synth('Warm up.', { speed: 1 }); return self.postMessage({ ok: 1 }); }
  let audio = 0;
  for (const p of await synth(m.text, { speed: m.speed })) audio += p.audio.length / 24000;
  self.postMessage({ audio });
};
