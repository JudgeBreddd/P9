// Snap guides for Edit layout. While a tile moves or resizes, dotted lines run along its edges across the whole grid; a
// line turns accent when that edge lines up with another tile's edge, and a "w × h" badge rides the corner while resizing.
// The dot matrix behind the tiles comes from CSS using the cell size set here (--<prefix>-cw, --<prefix>-ch).
// prefix = the class prefix; bento.css uses "bento". per = board columns per 12-column unit (2 on a 24-column board, so
// the badge reads in whole units with halves: "3.5 × 3").
export function attachGuides(grid, gridEl, prefix = 'bento', per = 1) {
  const unit = (n) => String(Math.round((n / per) * 100) / 100);
  const layer = document.createElement('div');
  layer.className = prefix + '-guides';
  layer.setAttribute('aria-hidden', 'true');
  gridEl.append(layer);

  const cells = () => {
    const cw = grid.cellWidth(), ch = grid.getCellHeight(true);
    gridEl.style.setProperty('--' + prefix + '-cw', cw + 'px');
    gridEl.style.setProperty('--' + prefix + '-ch', ch + 'px');
    return { cw, ch };
  };

  const draw = (node, sizing) => {
    const { cw, ch } = cells();
    const xs = new Set(), ys = new Set();
    for (const el of grid.getGridItems()) {
      const n = el.gridstackNode;
      if (!n || n === node) continue;
      xs.add(n.x).add(n.x + n.w);
      ys.add(n.y).add(n.y + n.h);
    }
    let html = '';
    for (const x of [node.x, node.x + node.w]) html += `<i class="${prefix}-guide ${prefix}-guide-v${xs.has(x) ? ' is-match' : ''}" style="left:${x * cw}px"></i>`;
    for (const y of [node.y, node.y + node.h]) html += `<i class="${prefix}-guide ${prefix}-guide-h${ys.has(y) ? ' is-match' : ''}" style="top:${y * ch}px"></i>`;
    if (sizing) html += `<b class="${prefix}-size" style="left:${(node.x + node.w) * cw}px;top:${(node.y + node.h) * ch}px">${unit(node.w)} × ${unit(node.h)}</b>`;
    layer.innerHTML = html;
  };
  const clear = () => { layer.innerHTML = ''; gridEl.classList.remove(prefix + '-moving'); };

  for (const [startEv, moveEv, stopEv, sizing] of [['dragstart', 'drag', 'dragstop', false], ['resizestart', 'resize', 'resizestop', true]]) {
    grid.on(startEv, (_e, el) => { gridEl.classList.add(prefix + '-moving'); draw(el.gridstackNode, sizing); });
    grid.on(moveEv, (_e, el) => draw(el.gridstackNode, sizing));
    grid.on(stopEv, clear);
  }
  return { cells, clear };
}
