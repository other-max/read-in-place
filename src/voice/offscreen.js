// Plays the built-in voices. The service worker sends speak, stop, pause, resume, prefetch,
// and warm. This page sends back start, word, end, and error events for the utterance.
import { stretch } from './stretch.js';

const G = globalThis.RIP_COMMON.GLINT;

// key -> { job, text, groups, parts: [] (by run, filled in any order), running: Set, done, error, wake }
const cache = new Map();
let cur = null; // the utterance playing now
let ahead = []; // cache keys of the sentences after the one playing
let jobs = 0;

const DEBUG = false;
const dbg = (...a) => DEBUG && console.log('[glint]', Math.round(performance.now()), ...a);
dbg('isolated', self.crossOriginIsolated, navigator.hardwareConcurrency);

// ---- making speech: a few workers side by side ----
// One model doesn't get much faster past a few threads, but several models working on
// different runs do, even runs of one sentence. On a 16-core computer, four workers of three
// threads make speech about twice as fast as one worker of eight. All of them start loading
// when reading starts, and the extras close after five minutes of rest.
// Each worker holds its own copy of the model, about 280 MB, so memory limits them too
// (Chrome reports at most 8 GB).
const CORES = navigator.hardwareConcurrency || 4, MEMORY = navigator.deviceMemory || 4;
const MAX_WORKERS = Math.max(1, Math.min(4, Math.floor(CORES / 4), Math.floor(MEMORY / 2)));
const THREADS = Math.max(1, Math.min(4, Math.floor((CORES - 2) / MAX_WORKERS)));
const SPARE = MAX_WORKERS >= 3 ? 1 : 0; // workers kept free for a jump
const pool = []; // { w, ready, busy, t0, idleSince }
let ratio = 1; // seconds of work per second of speech for one worker, as measured

function spawn() {
  const p = { w: new Worker(new URL('tts-worker.js', import.meta.url), { type: 'module' }),
    ready: false, busy: false, t0: 0, idleSince: 0 };
  p.w.onmessage = ({ data: m }) => fromWorker(p, m);
  p.w.onerror = e => dbg('worker error', e.message);
  p.w.postMessage({ type: 'warm', threads: THREADS });
  pool.push(p);
  dbg('workers', pool.length, 'threads', THREADS);
}

// What still needs making, most urgent first: the sentence playing, then those after it.
const wanted = () => [...new Set([cur?.e, ...ahead.map(k => cache.get(k))])]
  .filter(e => e && !e.done && !e.error);

// Pieces of work not yet handed out, most urgent first: plan a sentence, or make one run.
function todo() {
  const out = [];
  for (const e of wanted()) {
    if (!e.groups) { if (!e.planning) out.push({ e }); continue; }
    e.groups.forEach((g, gi) => { if (!e.parts[gi] && !e.running.has(gi)) out.push({ e, gi }); });
  }
  return out;
}

function pump() {
  const list = todo(), idle = pool.filter(p => p.ready && !p.busy);
  while (idle.length && list.length) {
    // Keep one worker free for sentences after the one playing, so that a jump (keys, a
    // click) never waits for runs of sentences it skipped. A model run can't be stopped.
    if (list[0].e !== cur?.e && SPARE && idle.length === 1) break;
    const p = idle.shift(), { e, gi } = list.shift();
    p.busy = true;
    p.t0 = performance.now();
    if (gi == null) {
      e.planning = true;
      p.w.postMessage({ type: 'plan', job: e.job, text: e.text, lang: e.lang });
    } else {
      e.running.add(gi);
      p.w.postMessage({ type: 'run', job: e.job, gi, group: e.groups[gi], last: gi === e.groups.length - 1,
        voice: e.voice, speed: e.speed });
    }
  }
  if (list.length && pool.length < MAX_WORKERS && pool.every(p => p.ready)) spawn();
}

function fromWorker(p, m) {
  dbg('worker', m.type, m.job ?? '', m.gi ?? '', m.message || '');
  if (m.type === 'loadError') {
    console.warn('Glint voice failed to load', m.message);
    pool.splice(pool.indexOf(p), 1);
    p.w.terminate();
    if (!pool.length) for (const e of wanted()) { e.error = m.message; [...e.wake].forEach(f => f()); }
    return;
  }
  const now = performance.now();
  p.busy = false;
  p.idleSince = now;
  if (m.type === 'ready') { p.ready = true; return pump(); }
  const e = [...cache.values()].find(x => x.job === m.job);
  if (e) {
    if (m.type === 'plan') {
      e.groups = m.groups;
      e.planning = false;
      if (!e.groups.length) e.done = true;
    } else if (m.type === 'part') {
      e.parts[m.gi] = { audio: m.audio, words: m.words };
      e.running.delete(m.gi);
      e.done = e.groups.every((_, i) => e.parts[i]);
      const secs = m.audio.length / SR;
      if (secs > 0.5) ratio = 0.8 * ratio + 0.2 * ((now - p.t0) / 1000 / secs);
    } else if (m.type === 'error') e.error = m.message;
    [...e.wake].forEach(f => f()); // a copy: each wakes once, and may wait again
  }
  pump();
}

// Close extra workers that have rested five minutes, to give back their memory.
setInterval(() => {
  const now = performance.now();
  for (const p of pool.slice(1)) {
    if (p.ready && !p.busy && now - p.idleSince > 300000) {
      pool.splice(pool.indexOf(p), 1);
      p.w.terminate();
    }
  }
}, 10000);

const forget = k => cache.delete(k);

// The voice model's own speed. Speeding up the audio afterwards (stretch.js) keeps every
// sound clear, while a fast model swallows short sounds, so the model speaks at 1x and the
// rest is stretched, as long as this computer can make speech fast enough. If it can't, the
// model speaks faster, by just enough, up to maxModelSpeed.
function modelSpeed(rate) {
  if (rate <= 1) return Math.max(0.5, rate);
  const ready = Math.max(1, pool.filter(p => p.ready).length - SPARE);
  const canMake = (ready / ratio) * 0.85; // seconds of speech per second, with room
  const speed = Math.min(G.maxModelSpeed, Math.max(1, Math.ceil((rate / canMake) * 8) / 8));
  dbg('model speed', speed, 'for', rate, 'workers', ready, 'ratio', ratio.toFixed(2));
  return speed;
}

const voiceOf = name => G.voices.find(v => v.voiceName === name) || G.voices[0];
const keyOf = (v, speed, text) => `${v.id}|${speed.toFixed(2)}|${text}`;

function request(text, voiceName, rate) {
  const v = voiceOf(voiceName), speed = modelSpeed(rate), key = keyOf(v, speed, text);
  let e = cache.get(key);
  if (!e || e.error) {
    e = { job: ++jobs, voice: v.id, lang: v.lang, speed, text, groups: null, planning: false, parts: [],
      running: new Set(), done: false, error: null, wake: new Set() };
    cache.set(key, e);
    // Forget the oldest audio, but never what is playing or coming up next.
    for (const [k, x] of cache) {
      if (cache.size <= 12) break;
      if (k !== key && x !== cur?.e && !ahead.includes(k)) forget(k);
    }
  }
  return { key, e, skip: 0, playback: rate / speed };
}

// Audio already made (or being made) for this text, or for a sentence it is the end of.
// Restarting from a word after a pause or a speed change then plays at once: seek to the
// word and change the playback rate. Not used when it would mean slowing audio down much.
function reuse(text, voiceName, rate) {
  const v = voiceOf(voiceName), want = modelSpeed(rate);
  let best = null;
  for (const [key, e] of cache) {
    if (e.error || e.voice !== v.id || !e.text.endsWith(text)) continue;
    const skip = e.text.length - text.length;
    if (skip && !/\s/.test(e.text[skip - 1])) continue; // must start on a word
    if (rate / e.speed < 0.9) continue;
    const score = Math.abs(Math.log(e.speed / want)) + (e.done ? 0 : 0.05);
    if (!best || score < best.score) best = { key, e, skip, playback: rate / e.speed, score };
  }
  return best;
}

const send = (id, ev) => chrome.runtime.sendMessage({ type: 'glintEvent', id, ev }).catch(() => {});

// Playback goes through Web Audio, not <audio>. Each part is queued to start the moment the
// one before it ends, so a sentence plays without gaps. Chrome also shows its media controls
// for <audio> longer than a few seconds, which made a toolbar icon come and go as we read.
const SR = 24000;
let ctx = null, gain = null;
function audioOut() {
  if (!ctx) {
    ctx = new AudioContext({ sampleRate: SR, latencyHint: 'playback' });
    gain = ctx.createGain();
    gain.connect(ctx.destination);
  }
  return ctx;
}

function speak({ id, text, voiceName, rate = 1, volume = 1 }) {
  stop();
  const { e, skip, playback } = reuse(text, voiceName, rate) || request(text, voiceName, rate);
  // Drop unfinished work for text that reading has moved past. Keep work for this text and
  // the sentences after it at any speed, since it can be reused at a new rate.
  const texts = [e.text, ...ahead.map(k => cache.get(k)?.text)];
  for (const [k, x] of cache) if (!x.done && !texts.includes(x.text)) forget(k);
  const out = audioOut();
  out.resume().catch(() => {});
  gain.gain.value = volume;
  cur = { id, e, skip, part: 0, playback, at: 0, marks: [], w: 0, sources: [], timer: 0,
    started: false, finished: false, first: true };
  cur.timer = setInterval(() => tick(cur), 15);
  next(cur);
  pump();
}

// Queues every part that is ready, in order. Called again as each new part arrives.
function next(u) {
  if (cur !== u) return;
  for (let p; (p = u.e.parts[u.part]); u.part++) {
    if (p.words.length && p.words.at(-1).charIndex < u.skip) continue; // before the start
    const words = p.words.filter(x => x.charIndex >= u.skip);
    // Starting partway into the first part: begin just before the first word.
    const off = u.first && u.skip && words.length ? Math.max(0, words[0].t - 0.03) : 0;
    u.first = false;
    const pcm = stretch(p.audio.subarray(Math.round(off * SR)), u.playback);
    const buf = ctx.createBuffer(1, pcm.length, SR);
    buf.copyToChannel(pcm, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(gain);
    const when = Math.max(u.at, ctx.currentTime + 0.03);
    src.start(when);
    u.sources.push(src);
    src.onended = () => { const i = u.sources.indexOf(src); if (i >= 0) u.sources.splice(i, 1); };
    u.at = when + buf.duration;
    for (const x of words) u.marks.push({ at: when + (x.t - off) / u.playback, charIndex: x.charIndex - u.skip });
    dbg('queue part', u.part, 'secs', buf.duration.toFixed(2), 'wait', (when - ctx.currentTime).toFixed(2));
    if (!u.started) { u.started = true; send(u.id, { type: 'start', charIndex: 0 }); }
  }
  if (u.e.error) { send(u.id, { type: 'error', errorMessage: u.e.error }); stop(); return; }
  if (u.e.done) { u.finished = true; return; }
  const wake = () => { u.e.wake.delete(wake); next(u); };
  u.e.wake.add(wake);
}

// Sends word events as their time comes, and the end once the last part has played.
function tick(u) {
  if (cur !== u) return;
  const now = ctx.currentTime; // stands still while paused
  while (u.w < u.marks.length && u.marks[u.w].at <= now + 0.02) {
    send(u.id, { type: 'word', charIndex: u.marks[u.w++].charIndex });
  }
  if (u.finished && now >= u.at - 0.01) {
    send(u.id, { type: 'end', charIndex: 0 });
    stop();
  }
}

function stop() {
  if (!cur) return;
  clearInterval(cur.timer);
  for (const s of cur.sources) { s.onended = null; try { s.stop(); } catch {} s.disconnect(); }
  cur = null;
}

chrome.runtime.onMessage.addListener(m => {
  if (m.target !== 'glint-offscreen') return;
  dbg('msg', m.type, m.id ?? '', (m.text || '').slice(0, 30), m.rate ?? '');
  switch (m.type) {
    case 'speak': speak(m); break;
    case 'stop': stop(); break;
    case 'pause': ctx?.suspend(); break;
    case 'resume': ctx?.resume(); break;
    case 'prefetch': // the next few sentences, in reading order
      ahead = m.texts.map(text => {
        const r = reuse(text, m.voiceName, m.rate);
        return r && !r.skip ? r.key : request(text, m.voiceName, m.rate).key;
      });
      pump();
      break;
    case 'warm': while (pool.length < MAX_WORKERS) spawn(); break; // reading is about to start
  }
});
