// P9's "Main project" panel: the main project's name, folder and status line (overview.primary).
import { esc } from '../html.mjs';
import { head, minLine, panel } from './data.mjs';

export default {
  type: 'primary',
  label: 'Main project',
  instances: (d) => panel(d, 'primary', 'Main project', '★', { w: 4, h: 2 }),
  render(inst, d, view) {
    const p = d.primary && typeof d.primary === 'object' ? d.primary : null;
    if (view === 'min') return minLine(inst.title, inst.mark, p ? String(p.name ?? '') : 'No main project');
    return head(inst.title, inst.mark) + (p ? `<p class="k9-big">${esc(p.name)}</p><p class="k9-note k9-mono">${esc(p.path)}</p>`
      + (p.status ? `<p class="k9-text">${esc(String(p.status).replace(/\*\*/g, ''))}</p>` : '') : '<p class="k9-note">No main project.</p>');
  },
};
