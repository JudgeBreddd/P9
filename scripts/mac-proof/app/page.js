const $ = (id) => document.getElementById(id);
const show = (view) => {
  $('title').textContent = 'P9 Mac Test, build ' + view.build;
  $('where').textContent = view.blocked ? 'Drag P9 Mac Test into Applications, then open it from there.' : 'Do the buttons in order.';
  $('update').hidden = !view.canUpdate;
  $('report').textContent = view.report;
};
for (const button of document.querySelectorAll('button')) button.onclick = async () => {
  $('now').textContent = 'Working…';
  const view = await window.proof.run(button.dataset.step);
  $('now').textContent = view.error ?? 'Done.';
  show(view);
};
window.proof.run('read').then(show);
