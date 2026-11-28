const C = globalThis.RIP_COMMON;
const $ = id => document.getElementById(id);
let voices = [];
let settings = { ...C.DEFAULTS };

async function caps() {
  return (await chrome.storage.local.get('caps')).caps || {};
}

function currentVoice() {
  return voices.find(v => v.voiceName === settings.voiceName) ||
    C.pickVoice(voices, navigator.language);
}

function fillVoices() {
  const sel = $('voice');
  sel.innerHTML = '';
  const auto = currentVoiceAuto();
  sel.append(new Option(`Automatic${auto ? ` (${auto.voiceName})` : ''}`, ''));
  const groups = [
    ['On this device, with word highlighting', v => !v.remote && C.hasWord(v)],
    ['On this device', v => !v.remote && !C.hasWord(v)],
    ['Online', v => v.remote],
  ];
  const sorted = [...voices].sort((a, b) =>
    (a.lang || '').localeCompare(b.lang || '') || a.voiceName.localeCompare(b.voiceName));
  for (const [name, test] of groups) {
    const list = sorted.filter(test);
    if (!list.length) continue;
    const g = document.createElement('optgroup');
    g.label = name;
    for (const v of list) g.append(new Option(`${v.voiceName} (${v.lang || '?'})`, v.voiceName));
    sel.append(g);
  }
  sel.value = settings.voiceName;
}

function currentVoiceAuto() {
  return C.pickVoice(voices, navigator.language);
}

async function refreshVoiceInfo() {
  const v = currentVoice();
  const c = await caps();
  const cap = C.capFor(v, c);
  const m = v && c[v.voiceName];
  // Entries measured before 0.2.2 have no pace (cps), so they count as unmeasured and get redone.
  const notes = [];
  if (v) {
    notes.push(v.remote ? 'Online voice.' : 'On-device voice.');
    notes.push(C.hasWord(v) ? 'Reports each word, so highlighting is exact.' :
      'Does not report words, so word highlighting is estimated.');
  }
  if (!voices.length) {
    notes.push('Chrome found no voices on this computer, so nothing can be read aloud.',
      'On Linux, Chrome installed as a Flatpak cannot reach the system voices.',
      'Install Chrome from google.com/chrome, and make sure speech-dispatcher is installed.');
  }
  $('voice-note').textContent = notes.join(' ');
  const builtIn = C.isGlint(v?.voiceName);
  $('measure').hidden = builtIn;
  if (builtIn) {
    $('speed-note').textContent = `Top speed: ${C.fmt(cap)}x. Built-in voices need no measuring.`;
    fillRates(cap);
    return { v, cap, measured: true };
  }
  $('speed-note').textContent = m?.best ?
    `Top speed: ${C.fmt(cap)}x (measured).` :
    `Top speed: ${C.fmt(cap)}x (a guess until measured).`;
  fillRates(cap);
  return { v, cap, measured: !!m?.cps };
}

function fillRates(cap) {
  const sel = $('rate');
  sel.innerHTML = '';
  for (const r of C.stepsFor(cap)) sel.append(new Option(`${C.fmt(r)}x`, r));
  const r = Math.min(settings.rate, cap);
  sel.value = String(C.stepsFor(cap).reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a)));
}

async function measure() {
  const btn = $('measure');
  btn.disabled = true;
  $('speed-note').textContent = 'Measuring silently. This takes up to a minute.';
  const res = await chrome.runtime.sendMessage({ type: 'calibrate', voiceName: settings.voiceName });
  btn.disabled = false;
  if (res?.error) $('speed-note').textContent = res.error;
  else await refreshVoiceInfo();
}

async function test() {
  const v = currentVoice();
  chrome.tts.speak('This is how Glint Reader will sound at your chosen speed.', {
    voiceName: v?.voiceName, rate: C.engineRate(v, await caps(), Number($('rate').value) || 1), enqueue: false,
  });
}

// Show the start shortcut Chrome really assigned. It may be one the user picked, or none at
// all when another extension already had the key.
async function showShortcut() {
  const cmd = (await chrome.commands?.getAll?.())?.find(c => c.name === 'toggle-reader');
  if (!cmd) return;
  const keys = cmd.shortcut ? (cmd.shortcut.includes('+') ? cmd.shortcut.split('+') : [...cmd.shortcut]) : [];
  for (const el of document.querySelectorAll('.keys')) {
    el.replaceChildren();
    if (!keys.length) { el.textContent = 'your start shortcut'; continue; }
    keys.forEach((k, i) => {
      if (i && cmd.shortcut.includes('+')) el.append('+');
      const kbd = document.createElement('kbd');
      kbd.textContent = k;
      el.append(kbd);
    });
  }
  $('shortcut-note').textContent = keys.length ? '' :
    'No start shortcut is set, so another extension may be using it. Choose one below, or click the toolbar icon.';
}

// "Start with a knob": a tiny script on every site that only listens for F16 (knob-start.js).
const ALL_SITES = ['https://*/*', 'http://*/*'];
const KNOB_SCRIPT = { id: 'knob-start', js: ['content/knob-start.js'], matches: ALL_SITES,
  runAt: 'document_idle', persistAcrossSessions: true };

async function knobOn() {
  const have = await chrome.scripting.getRegisteredContentScripts({ ids: [KNOB_SCRIPT.id] });
  return have.length > 0 && await chrome.permissions.contains({ origins: ALL_SITES });
}

async function knobSetup() {
  const box = $('knobStart');
  box.checked = await knobOn();
  box.addEventListener('change', async () => {
    $('knob-note').textContent = '';
    if (box.checked) {
      const ok = await chrome.permissions.request({ origins: ALL_SITES }).catch(() => false);
      if (!ok) { box.checked = false; $('knob-note').textContent = 'Not allowed, so the knob starts nothing.'; return; }
      await chrome.scripting.unregisterContentScripts({ ids: [KNOB_SCRIPT.id] }).catch(() => {});
      await chrome.scripting.registerContentScripts([KNOB_SCRIPT]);
      $('knob-note').textContent = 'On. Reload open tabs to use it there.';
    } else {
      await chrome.scripting.unregisterContentScripts({ ids: [KNOB_SCRIPT.id] }).catch(() => {});
      await chrome.permissions.remove({ origins: ALL_SITES }).catch(() => {});
      $('knob-note').textContent = 'Off.';
    }
  });
}

async function init() {
  showShortcut();
  addEventListener('focus', showShortcut); // back from Chrome's shortcuts page
  settings = await chrome.storage.sync.get(C.DEFAULTS);
  voices = await chrome.tts.getVoices();
  fillVoices();
  $('wordColor').value = settings.wordColor;
  $('sentenceColor').value = settings.sentenceColor;
  const { measured } = await refreshVoiceInfo();
  if (!measured && currentVoice()) measure();

  $('voice').addEventListener('change', async e => {
    settings.voiceName = e.target.value;
    await chrome.storage.sync.set({ voiceName: settings.voiceName });
    const { measured: m } = await refreshVoiceInfo();
    if (!m) measure();
  });
  $('rate').addEventListener('change', e => {
    settings.rate = Number(e.target.value);
    chrome.storage.sync.set({ rate: settings.rate });
  });
  for (const id of ['wordColor', 'sentenceColor']) {
    $(id).addEventListener('change', e => chrome.storage.sync.set({ [id]: e.target.value }));
  }
  $('test').addEventListener('click', test);
  $('measure').addEventListener('click', measure);
  knobSetup();
  $('shortcuts').addEventListener('click', () =>
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
}

init();
