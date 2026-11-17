// One voice model, run off the offscreen page's main thread. The page keeps a few of these
// and hands each one small piece of work at a time: plan a sentence into runs, or make one
// run's audio. So the page can always give the next free worker the most urgent piece, and
// several workers can share one long sentence.
import { load, plan, run } from './kokoro.js';

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'warm') {
      await load({ threads: m.threads });
      self.postMessage({ type: 'ready' });
    } else if (m.type === 'plan') {
      self.postMessage({ type: 'plan', job: m.job, groups: await plan(m.text, m.lang) });
    } else if (m.type === 'run') {
      const p = await run(m.group, { voice: m.voice, speed: m.speed, gi: m.gi, last: m.last });
      self.postMessage({ type: 'part', job: m.job, gi: m.gi, audio: p.audio, words: p.words }, [p.audio.buffer]);
    }
  } catch (e) {
    self.postMessage({ type: m.type === 'warm' ? 'loadError' : 'error', job: m.job, message: String(e?.message || e) });
  }
};
