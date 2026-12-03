// In-memory fake controller exporting the exact same functions as apps/web/src/controller.mjs.
import { createFakeStore } from './fake-store.mjs';

const FOCUS_NAMES = { chat: 'Chat Focus', dev: 'Dev Focus', mission: 'Mission Control', bento: 'Bento' };

export function mountShell({ askAdmin } = {}) {
  void askAdmin;
  const lifetime = new AbortController();
  const store = createFakeStore();
  const shell = document.querySelector('.shell');

  function applyFocus(focus) {
    if (!Object.hasOwn(FOCUS_NAMES, focus)) return;
    store.setFocus(focus);
    if (shell) shell.dataset.focus = focus;
    document.querySelectorAll('.fpane').forEach((pane) => {
      const on = pane.dataset.focus === focus;
      pane.classList.toggle('on', on);
      pane.inert = !on;
    });
    document.querySelectorAll('[data-focus-btn]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.focusBtn === focus));
    });
    const title = document.querySelector('#focusTitle');
    if (title) title.textContent = FOCUS_NAMES[focus];
  }

  document.querySelectorAll('[data-focus-btn]').forEach((btn) => {
    btn.addEventListener('click', () => applyFocus(btn.dataset.focusBtn), { signal: lifetime.signal });
  });

  if (shell) shell.removeAttribute('data-pending');
  applyFocus('chat');
  globalThis.__p9FakeStore = store;
  try { performance.mark('p9-shell-usable'); } catch {}

  return () => {
    lifetime.abort();
    if (globalThis.__p9FakeStore === store) delete globalThis.__p9FakeStore;
  };
}
