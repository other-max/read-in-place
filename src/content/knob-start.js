// Loaded on every site only if the user turns on "Start with a knob" in settings. It listens
// for one key, F16 (a knob press), and asks the extension to start reading. It reads nothing
// on the page. Once the reader is loaded, content/knob.js handles the knob instead.
(() => {
  if (globalThis.__ripKnobStart) return;
  globalThis.__ripKnobStart = true;
  addEventListener('keydown', e => {
    if (globalThis.__rip?.knob || e.repeat) return;
    if (e.code !== 'F16' && e.key !== 'F16') return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    try {
      chrome.runtime.sendMessage({ type: 'knobStart' }).catch(() => {});
    } catch {
      return; // the extension was reloaded or removed
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
})();
