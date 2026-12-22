const references = /(`+)[\s\S]*?\1|https?:\/\/[^\s]+|(?<![\w/#])#[1-9]\d{0,9}(?![\w/])/g;

export function referenceParts(text) {
  let from = 0;
  const parts = [];
  for (const match of text.matchAll(references)) {
    if (!match[0].startsWith('#') || Number(match[0].slice(1)) > 2147483647) continue;
    if (from < match.index) parts.push(text.slice(from, match.index));
    parts.push(Number(match[0].slice(1)));
    from = match.index + match[0].length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

export function linkReferences(html) {
  if (!html.includes('#')) return html;
  const content = document.createElement('template');
  content.innerHTML = html;
  const walker = document.createTreeWalker(content.content, NodeFilter.SHOW_TEXT);
  const replace = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('a, button, code, pre, .link')) continue;
    const parts = referenceParts(node.textContent);
    if (parts.some(p => typeof p === 'number')) replace.push([node, parts]);
  }
  for (const [node, parts] of replace) node.replaceWith(...parts.map(part => {
    if (typeof part === 'string') return part;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-primary underline';
    button.dataset.githubReference = String(part);
    button.textContent = '#' + part;
    return button;
  }));
  return replace.length ? content.innerHTML : html;
}
