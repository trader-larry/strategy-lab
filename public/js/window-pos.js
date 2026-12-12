// Remembers the size and position of the Strategy Lab app window and puts it back the next time the app opens.
// Chrome and Edge are supposed to do this for --app windows themselves, but often reopen them larger than
// they were left. Only runs in an app window (no address bar), so a normal browser tab is never resized.
(function () {
  const KEY = 'sl-window';
  const appWindow = window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches;
  if (!appWindow) return;

  const now = () => ({ x: window.screenX, y: window.screenY, w: window.outerWidth, h: window.outerHeight });
  const usable = g => g && g.w >= 400 && g.h >= 300;

  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* ignore a bad value */ }

  if (usable(saved)) {
    // Chrome keeps a moved window on a screen, so a monitor that has since been unplugged is fine.
    try {
      window.resizeTo(saved.w, saved.h);
      window.moveTo(saved.x, saved.y);
    } catch (e) { /* the browser refused; leave the window as it opened */ }
  }

  let last = JSON.stringify(now());
  function save() {
    const g = now();
    if (!usable(g)) return; // skip minimized windows
    const s = JSON.stringify(g);
    if (s === last) return;
    last = s;
    localStorage.setItem(KEY, s);
  }
  // Moving a window fires no event, so check once a second as well as on resize and close.
  // Wait a moment first so the restore above has taken effect before anything is saved.
  setTimeout(() => {
    last = '';
    save();
    setInterval(save, 1000);
    window.addEventListener('resize', save);
    window.addEventListener('pagehide', save);
    window.addEventListener('beforeunload', save);
  }, 1500);
})();
