// Kokoro-82M text to speech with word timings. Runs inside tts-worker.js.
// Each word is turned into sounds on its own, so every sound the model times belongs to
// exactly one word of the text we were given. That is what makes the word timings exact.
import * as ort from './vendor/ort.wasm.min.mjs';
import { phonemize } from './vendor/phonemizer.js';

const BASE = new URL('./', import.meta.url).href;
const get = async url => {
  const r = await fetch(url).catch(e => { throw new Error(`${e.message}: ${url}`); });
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`);
  return r;
};
const SR = 24000, HOP = 600; // samples per second, samples per duration frame

let session = null, vocab = null, PUNCT_IDS = new Set();
const styles = new Map();
const wordCache = new Map();

export async function load(opts = {}) {
  if (session) return;
  ort.env.wasm.wasmPaths = BASE + 'vendor/';
  ort.env.wasm.numThreads = opts.threads ?? (self.crossOriginIsolated ?
    Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 2)) : 1);
  const [model, tok] = await Promise.all([
    get(BASE + (opts.model || 'model/kokoro.onnx')).then(r => r.arrayBuffer()),
    get(BASE + 'model/tokenizer.json').then(r => r.json()),
  ]);
  vocab = tok.model.vocab;
  PUNCT_IDS = new Set([...PUNCT].map(c => vocab[c]));
  session = await ort.InferenceSession.create(model, {
    executionProviders: ['wasm'], graphOptimizationLevel: 'all',
  });
}

async function style(id) {
  if (!styles.has(id)) {
    const buf = await get(`${BASE}voices/${id}.bin`).then(r => r.arrayBuffer());
    styles.set(id, new Float32Array(buf));
  }
  return styles.get(id);
}

// ---- text to sounds ----

const PUNCT = ';:,.!?—…"()“”';
const EDGE = /[^\p{L}\p{N}$£%&@#'’]+/u;

// Years, times, money, and decimals, read the way people say them (from kokoro-js).
function year(t) {
  if (t.includes('.')) return t;
  if (t.includes(':')) {
    const [h, m] = t.split(':').map(Number);
    return m === 0 ? `${h} o'clock` : m < 10 ? `${h} oh ${m}` : `${h} ${m}`;
  }
  const y = parseInt(t.slice(0, 4), 10);
  if (y < 1100 || y % 1000 < 10) return t;
  const a = t.slice(0, 2), b = parseInt(t.slice(2, 4), 10), s = t.endsWith('s') ? 's' : '';
  if (y % 1000 >= 100 && y % 1000 <= 999) {
    if (b === 0) return `${a} hundred${s}`;
    if (b < 10) return `${a} oh ${b}${s}`;
  }
  return `${a} ${b}${s}`;
}
function money(t) {
  const unit = t[0] === '$' ? 'dollar' : 'pound';
  if (isNaN(Number(t.slice(1)))) return `${t.slice(1)} ${unit}s`;
  if (!t.includes('.')) return `${t.slice(1)} ${unit}${t.slice(1) === '1' ? '' : 's'}`;
  const [a, b] = t.slice(1).split('.'), c = parseInt(b.padEnd(2, '0'), 10);
  const small = t[0] === '$' ? (c === 1 ? 'cent' : 'cents') : (c === 1 ? 'penny' : 'pence');
  return `${a} ${unit}${a === '1' ? '' : 's'} and ${c} ${small}`;
}
const TITLES = { 'dr.': 'Doctor', 'mr.': 'Mister', 'mrs.': 'Missus', 'ms.': 'Miss', 'st.': 'Saint',
  'etc.': 'etcetera', 'vs.': 'versus', 'e.g.': 'for example', 'i.e.': 'that is' };

function normalize(w) {
  const t = TITLES[w.toLowerCase()];
  if (t) return t;
  return w
    .replace(/[‘’]/g, "'")
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(/^[$£]\d+(?:\.\d\d?)?$/, money)
    .replace(/^\d{4}s?$|^(?:[1-9]|1[0-2]):[0-5]\d$/, year)
    .replace(/\d*\.\d+/g, m => { const [a, b] = m.split('.'); return `${a} point ${b.split('').join(' ')}`; })
    .replace(/(?<=\d)-(?=\d)/g, ' to ')
    .replace(/&/g, ' and ')
    .replace(/%/g, ' percent')
    .replace(/[—–\-/]+/g, ' ');
}

async function sounds(word, lang) {
  const key = lang + '|' + word;
  if (wordCache.has(key)) return wordCache.get(key);
  let p = (await phonemize(normalize(word), lang === 'en-GB' ? 'en' : 'en-us')).join(' ');
  p = p.replace(/ʲ/g, 'j').replace(/r/g, 'ɹ').replace(/x/g, 'k').replace(/ɬ/g, 'l')
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' ');
  if (lang !== 'en-GB') p = p.replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di');
  p = p.trim();
  if (wordCache.size > 5000) wordCache.clear();
  wordCache.set(key, p);
  return p;
}

const punctOf = s => [...s.replace(/[«]/g, '“').replace(/[»]/g, '”').replace(/[–]/g, '—')]
  .filter(c => PUNCT.includes(c)).join('');

// Splits text into words, each with its tokens. Returns [{ charIndex, ids }].
async function tokenize(text, lang) {
  const out = [];
  for (const m of text.matchAll(/\S+/g)) {
    const raw = m[0];
    const lead = raw.match(new RegExp('^' + EDGE.source, 'u'))?.[0] || '';
    const rest = raw.slice(lead.length);
    const trail = rest.match(new RegExp(EDGE.source + '$', 'u'))?.[0] || '';
    const core = rest.slice(0, rest.length - trail.length);
    const ph = core ? await sounds(core, lang) : '';
    const str = punctOf(lead) + ph + punctOf(trail);
    if (!str) continue;
    const ids = [...str].map(c => vocab[c]).filter(x => x != null);
    if (!ph && out.length) { out[out.length - 1].ids.push(...ids); continue; } // lone punctuation
    out.push({ charIndex: m.index, ids });
  }
  return out;
}

// Groups words into short runs, cut at punctuation where possible. Each run is played as
// soon as it is made, so speech starts quickly and a long sentence never waits on one big
// run. Runs start short and grow by about a third up to PART_MAX. Workers make the runs of a
// sentence side by side, so each run is ready by the time the ones before it have played,
// even at 3x. A run of about 110 sounds is about 7 seconds of speech at 1x.
const FIRST_MAX = 30, PART_MAX = 110;
function chunks(words) {
  const cost = w => w.ids.length + 1;
  const out = [];
  let i = 0;
  while (i < words.length) {
    const max = Math.min(PART_MAX, Math.round(FIRST_MAX * 1.35 ** out.length));
    let rest = 0;
    for (let k = i; k < words.length; k++) rest += cost(words[k]);
    if (rest <= max * 1.25) { out.push(words.slice(i)); break; } // no short leftover run
    let n = 0, end = i, punct = 0;
    while (end < words.length && n + cost(words[end]) <= max) {
      n += cost(words[end++]);
      if (n >= max * 0.3 && PUNCT_IDS.has(words[end - 1].ids.at(-1))) punct = end;
    }
    const cut = punct || Math.max(end, i + 1);
    out.push(words.slice(i, cut));
    i = cut;
  }
  return out;
}

// Everything made for a text: [{ audio: Float32Array (24 kHz), words: [{ charIndex, t }] }].
export async function synth(text, opts = {}) {
  const out = [];
  for await (const p of parts(text, opts)) { out.push(p); opts.onPart?.(p); }
  return out;
}

// Makes a text's audio one part at a time. speed is the model's own speed.
export async function* parts(text, { voice = 'af_heart', lang = 'en-US', speed = 1 } = {}) {
  const groups = await plan(text, lang);
  for (const [gi, g] of groups.entries()) yield await run(g, { voice, speed, gi, last: gi === groups.length - 1 });
}

// Splits a text into runs ready for the model. Runs don't depend on each other, so separate
// workers can make the parts of one sentence at the same time.
// Returns [{ ids, first: token index of each word, chars: each word's charIndex, punct }].
export async function plan(text, lang = 'en-US') {
  await load();
  const words = await tokenize(text, lang);
  return chunks(words).map(group => {
    const ids = [0], first = [];
    group.forEach((w, i) => {
      if (i) ids.push(vocab[' ']);
      first.push(ids.length);
      ids.push(...w.ids);
    });
    ids.push(0);
    return { ids, first, chars: group.map(w => w.charIndex), punct: PUNCT_IDS.has(group.at(-1).ids.at(-1)) };
  });
}

// Makes one run's audio. gi is its place in the sentence and last says if it ends it.
export async function run(g, { voice = 'af_heart', speed = 1, gi = 0, last = true } = {}) {
  await load();
  const st = await style(voice);
  const n = Math.min(g.ids.length - 2, 509);
  const out = await session.run({
    input_ids: new ort.Tensor('int64', BigInt64Array.from(g.ids, BigInt), [1, g.ids.length]),
    style: new ort.Tensor('float32', st.slice(n * 256, n * 256 + 256), [1, 256]),
    speed: new ort.Tensor('float32', [speed], [1]),
  });
  const dur = out['/encoder/Clip_output_0'].data;
  const at = [];
  let f = 0;
  for (let i = 0; i < dur.length; i++) { at.push(f); f += Number(dur[i]); }
  let audio = out.waveform.data;
  const times = g.first.map(i => (at[i] * HOP) / SR);
  // The model pads each run with silence at both ends. Where runs of one sentence join,
  // keep only a short pause, or a comma's worth after punctuation.
  let from = 0, to = audio.length;
  if (gi > 0) from = Math.max(0, Math.round((times[0] - 0.05) * SR));
  if (!last) {
    while (to > from && Math.abs(audio[to - 1]) < 0.02) to--;
    to = Math.min(audio.length, to + Math.round((g.punct ? 0.2 : 0.05) * SR));
  }
  if (from || to < audio.length) audio = audio.slice(from, to);
  return { audio, words: g.chars.map((c, i) => ({ charIndex: c, t: times[i] - from / SR })) };
}
