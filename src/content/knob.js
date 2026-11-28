// A knob (such as a macropad's) that sends F14 (turn back), F15 (turn forward), and F16 (press).
//   turn          next or previous paragraph; a quick spin lands, then speaks once
//   click         start, pause, or resume
//   double click  faster
//   hold          slower
//   tap and hold  stop and close the reader
// No app types with these keys, so they work even while focus is in a text box.
(() => {
  const R = globalThis.__rip;
  if (R.knob) return;
  const rd = R.reader, P = R.platform;

  const KNOB = { F14: 'prev', F15: 'next', F16: 'press' };
  const SETTLE = 180; // ms after the last turn before speaking
  const DOUBLE = 300; // a second click within this long is a double click
  const HOLD = 500; // pressed this long is a hold

  let down = false, held = false, second = false, holdTimer = 0, clickTimer = 0;

  const which = e => KNOB[e.code] || KNOB[e.key];

  function click() {
    if (rd.state === 'off') rd.start();
    else rd.togglePause();
  }

  function press() {
    down = true;
    held = false;
    // A press soon after a click: a double click, or a tap and hold that stops.
    second = !!clickTimer;
    clearTimeout(clickTimer);
    clickTimer = 0;
    holdTimer = setTimeout(() => {
      held = true;
      if (second) rd.stop();
      else rd.changeRate(-1);
    }, HOLD);
  }

  function lift() {
    if (!down) return; // the press began before this page could see it
    down = false;
    clearTimeout(holdTimer);
    if (held) return;
    if (second) {
      second = false;
      rd.changeRate(+1);
    } else {
      clickTimer = setTimeout(() => { clickTimer = 0; click(); }, DOUBLE);
    }
  }

  function mine(e) {
    const k = which(e);
    if (!k || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
    if (!P.alive()) return null; // orphaned copy after the extension reloaded
    e.preventDefault();
    e.stopImmediatePropagation();
    return k;
  }

  addEventListener('keydown', e => {
    const k = mine(e);
    if (!k) return;
    if (k === 'press') { if (!e.repeat && !down) press(); return; }
    rd.nav('block', k === 'next' ? +1 : -1, SETTLE);
  }, true);

  addEventListener('keyup', e => {
    if (mine(e) === 'press') lift();
  }, true);

  addEventListener('keypress', e => { mine(e); }, true);

  R.knob = { KNOB, SETTLE, DOUBLE, HOLD };
})();
