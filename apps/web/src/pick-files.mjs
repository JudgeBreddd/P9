// The system's file picker behind an attach button. Its input is made in code and stays in the page, hidden, until the pick
// or the cancel: iOS Safari can drop an input that is not in the page while its photo picker or camera is open, and the pick
// is lost. One at a time, so a browser that never says cancel leaves one input at most, gone at the next pick.
// take(files) gets what was picked; say(words) is told when a pick came back with nothing in it.
export function pickFiles(take, say) {
  document.getElementById('p9-pick-files')?.remove();
  const el = Object.assign(document.createElement('input'), { type: 'file', multiple: true, hidden: true, id: 'p9-pick-files' });
  // In the page its events would reach the page's own click listeners, which close menus.
  el.onclick = e => e.stopPropagation();
  el.oncancel = e => { e.stopPropagation(); el.remove(); };
  el.onchange = e => {
    e.stopPropagation();
    const files = [...(el.files ?? [])];
    el.remove();
    if (files.length) take(files); else say('Nothing was added: the picker handed over no file. Try again.');
  };
  document.body.append(el);
  el.click();
}
