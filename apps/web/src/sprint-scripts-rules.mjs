// A sprint's hooks.json rows (SECURITY.md § Sprint scripts), for the project page and both Sprint scripts windows: [] for an
// empty file, null for one that is not a scripts list. The server parses it for real and refuses what it cannot read.
// Its own module, not helpers.mjs, so the shell's startup bundle does not carry it.
export const scriptsOf = sp => { const text = sp.files.find(f => f.name === 'hooks.json')?.text ?? ''; if (!text.trim()) return [];
  try { const rows = JSON.parse(text)?.scripts; return Array.isArray(rows) && rows.every(r => r && typeof r.name === 'string' && typeof r.command === 'string' && typeof r.point === 'string') ? rows : null; } catch { return null; } };
export const scriptLine = s => `${s.name} (${s.point === 'every' ? `repeats every ${s.every} minutes` : s.point}${s.blocking === true ? ', blocking' : ''}): ${s.command}`;
