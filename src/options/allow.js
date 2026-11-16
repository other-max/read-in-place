// Asks for access to one site's frames, then tells the service worker to start reading there.
const q = new URLSearchParams(location.search);
const origin = q.get('origin');
document.getElementById('site').textContent = new URL(origin).hostname;

document.getElementById('allow').onclick = async () => {
  const ok = await chrome.permissions.request({ origins: [origin + '/*'] }).catch(() => false);
  if (!ok) {
    document.getElementById('status').textContent = 'Not allowed. Glint Reader will not read this frame.';
    return;
  }
  await chrome.runtime.sendMessage({ type: 'frameAllowed', tabId: +q.get('tab'),
    frameId: +q.get('frame'), toEnd: q.get('toEnd') === '1' });
  window.close();
};
document.getElementById('cancel').onclick = () => window.close();
