import { esc, md } from './helpers.mjs';
// Artifacts (item 19, threat model row 65). An agent marks one with a fenced block whose info string reads
//   ```<type> artifact [panel|pinned|full] [title words]
// type: html, svg, mermaid, jsx/tsx/react, md/markdown; any other language is a code artifact. No mode word = inline: the
// chat draws it where the block sits, full width, in its frame (next/visual.tsx); a block inside a list or quote is a chip
// (mdReply, helpers.mjs). The block itself never runs in the chat page. A viewer without
// this (an older P9, a terminal) shows it as ordinary code. /next on the desktop and the phone shares this file.
const KINDS = { html: 'html', svg: 'svg', mermaid: 'mermaid', jsx: 'react', tsx: 'react', react: 'react', md: 'markdown', markdown: 'markdown' };
export const ART_MODES = ['inline', 'panel', 'pinned', 'full'];
export const noteKind = k => k === 'plan' ? 'markdown' : k; // #614: the Plan and a Markdown copy of it share one comment state (the reuse checks)
// One artifact version's identity: two sends of the same title differ by it.
export const artSig = a => JSON.stringify([a.kind, a.lang, a.title, a.src]);
export const KIND_NAMES = { html: 'HTML', svg: 'SVG', mermaid: 'Mermaid', react: 'React', markdown: 'Markdown', plan: 'Markdown', code: 'Code', image: 'Image', diff: 'Diff' };
export function artifactInfo(info) {
  const w = String(info ?? '').trim().split(/\s+/);
  if (w[1]?.toLowerCase() !== 'artifact' || !/^[\w+#.-]{1,32}$/.test(w[0])) return null;
  const mode = ART_MODES.includes(w[2]?.toLowerCase()) ? w[2].toLowerCase() : null, kind = KINDS[w[0].toLowerCase()] ?? 'code';
  return { kind, lang: w[0], mode: mode ?? 'inline', title: w.slice(mode ? 3 : 2).join(' ').slice(0, 120) || KIND_NAMES[kind] + (kind === 'code' ? ' · ' + w[0] : '') };
}
// The chip that stands in for the block: everything in it is escaped text, src included (a click reads it back from the dataset).
export const artifactChip = (a, src) => `<button type="button" class="artifact-chip" data-artifact data-kind="${esc(a.kind)}" data-lang="${esc(a.lang)}" data-mode="${esc(a.mode)}" data-title="${esc(a.title)}" data-src="${esc(src)}" title="Open the artifact"><span class="art-kind">${esc(KIND_NAMES[a.kind])}</span><span class="art-title">${esc(a.title)}</span></button>`;
export const chipArtifact = b => ({ kind: b.dataset.kind, lang: b.dataset.lang, mode: b.dataset.mode, title: b.dataset.title, src: b.dataset.src });
// Every artifact of a reply's text, in order (the newest opens by itself when the turn ends).
export const artifactsIn = text => {
  const out = [];
  md.walkTokens(md.lexer(String(text ?? '')), t => { const a = t.type === 'code' && artifactInfo(t.lang); if (a) out.push({ ...a, src: t.text }); });
  return out;
};

// Comments on an artifact (artifact-frame.mjs artifactView, NextApp's notes): one ordinary user message, each comment under its quote.
export const commentsText = (title, list) => `Comments on "${title}":\n\n` + list.map(c =>
  (c.quote ? c.quote.split('\n').map(l => '> ' + l).join('\n') + '\n\n' : '') + c.text).join('\n\n');
