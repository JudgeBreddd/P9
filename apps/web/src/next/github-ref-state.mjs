// State colours, labels, symbol kinds and draft-text removal for GitHub PR and issue #N references.
// First matching row wins: merged -> purple; issue or closed without merging -> blue; draft -> grey in lists, blue
// elsewhere; checks failed or conflicts -> red; ready (not draft, checks passed, no conflict) -> green; else blue.
export function refTone(x, inList = false) {
  if (!x) return 'blue';
  if (x.kind !== 'issue' && x.state === 'MERGED') return 'purple';
  if (x.kind === 'issue' || x.state === 'CLOSED') return 'blue';
  if (x.draft) return inList ? 'grey' : 'blue';
  if (x.checks === 'FAILURE' || x.checks === 'ERROR' || x.mergeable === 'CONFLICTING') return 'red';
  if (x.checks === 'SUCCESS' && x.mergeable !== 'CONFLICTING') return 'green';
  return 'blue';
}

// Human-readable state label for screen readers, tooltips and hover cards, so colour is never the only sign.
export function refStateWord(x) {
  if (!x) return '';
  if (x.kind === 'issue') return x.state === 'CLOSED' ? 'closed issue' : 'open issue';
  if (x.state === 'MERGED') return 'merged';
  if (x.state === 'CLOSED') return 'closed';
  if (x.draft) return 'draft';
  if (x.mergeable === 'CONFLICTING') return 'conflicts';
  if (x.checks === 'FAILURE' || x.checks === 'ERROR') return 'checks failing';
  if (x.checks === 'SUCCESS') return 'ready';
  if (x.checks === 'PENDING' || x.checks === 'EXPECTED') return 'checks running';
  return 'open';
}

export function refSymbolKind(x) {
  if (!x || x.kind === 'issue') return 'issue';
  if (x.state === 'MERGED') return 'merged';
  if (x.state === 'CLOSED') return 'closed';
  if (x.draft) return 'draft';
  return 'open';
}

// Remove every occurrence of #number from draft text without touching code spans, URLs, or longer numbers.
const REFS = /(`+)[\s\S]*?\1|https?:\/\/[^\s]+|(?<![\w/#])#[1-9]\d{0,9}(?![\w/])/g;
export function removeRef(text, number) {
  const want = '#' + number;
  let out = '', from = 0;
  for (const m of text.matchAll(REFS)) {
    if (m[0] !== want) continue;
    let start = m.index, end = start + m[0].length;
    const before = out + text.slice(from, start), after = text.slice(end);
    if (before.endsWith(' ') && after.startsWith(' ')) end += 1;
    else if (!before && after.startsWith(' ')) end += 1;
    else if (before.endsWith(' ') && !after) start -= 1;
    if (start < from) out = out.replace(/ $/, '');
    else out += text.slice(from, start);
    from = end;
  }
  return out + text.slice(from);
}
