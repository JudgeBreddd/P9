// The cards an agent pinned with the P9 MCP server's pin_card (threat model row 42, apps/server/artifacts.mjs), and which
// worker report stays pinned. /next draws a card's text with its Markdown component, which shows HTML as text.
export const isReport = id => /^ready-[0-9a-f-]{36}$/.test(id);
// O109: a worker report the user closed stays closed until it says something new (the same worker's next report, or another worker's).
export const reportKey = (s, c) => s.id + '|' + c.id + '|' + c.text.length + '|' + [...c.text].reduce((h, ch) => (h * 31 + ch.codePointAt(0)) | 0, 0);
// The closed report keys, kept in this browser (desktop and phone each keep their own).
export const SHUT = { keys: /** @type {Set<string> | null} */ (null), get() { if (!this.keys) try { this.keys = new Set(JSON.parse(localStorage.getItem('p9-reports-closed') || '[]')); } catch { this.keys = new Set(); } return this.keys; },
  add(k) { this.get().add(k); try { localStorage.setItem('p9-reports-closed', JSON.stringify([...this.keys])); } catch {} } };
// shut: the closed report keys (SHUT.get()). Given, only the newest worker report not closed is pinned, with a close button; the
// others scroll with the chat (chat-view's 'report' events). Not given (phone), every card is pinned as before.
// The worker report pinned now: the newest one, unless it was closed or its worker was archived (gone(card id), window-3: archived
// is the daemon's word, so archive_chat, the sidebar or another window takes it down too; the phone does not pass it yet).
export function openReport(s, shut, gone) {
  const top = [...(s.cards?.values() ?? [])].filter(c => isReport(c.id)).sort((a, b) => s.cardAt.get(b.id) - s.cardAt.get(a.id))[0];
  return top && !shut.has(reportKey(s, top)) && !gone?.(top.id) ? top : null;
}
// The ledger's card events, applied in order: the same ID replaces that card in place, unpin removes it.
export function applyCard(s, type, d) {
  s.cards ||= new Map();
  if (type === 'unpin') s.cards.delete(d.id);
  // The arrival order lives beside the cards, not in them: the phone compares its cards as they are (its closed chip), so a card object stays { id, kind, text }.
  else { s.cards.set(d.id, { id: String(d.id), kind: String(d.kind), text: String(d.text ?? '') }); (s.cardAt ||= new Map()).set(d.id, (s.cardSeq = (s.cardSeq ?? 0) + 1)); }
}
