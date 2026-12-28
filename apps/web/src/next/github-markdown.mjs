// Only GitHub descriptions and comments use this renderer (threat model row 18).
import { Marked } from 'marked';
import { esc, linkShowsHost, webLink } from '../helpers.mjs';
import { linkReferences } from './github-reference.mjs';

const markdown = new Marked({ gfm: true, breaks: true, async: false, renderer: { image: t => esc(t.text) } });
const TAGS = new Set('a b blockquote br code del details em h1 h2 h3 h4 h5 h6 hr i li ol p pre s strong summary table tbody td th thead tr ul'.split(' '));
const HTML = 'http://www.w3.org/1999/xhtml';

export function githubMarkdown(text) {
  // Plain Markdown keeps the existing code views, colours and copy controls.
  if (!text.includes('<')) return null;
  const tokens = markdown.lexer(text);
  let hasHtml = false;
  markdown.walkTokens(tokens, token => { if (token.type === 'html') hasHtml = true; });
  if (!hasHtml) return null;

  // A template's document is inert, including resource loads and custom elements.
  const template = document.createElement('template');
  template.innerHTML = markdown.parser(tokens);
  const content = template.content;
  const comments = document.createTreeWalker(content, NodeFilter.SHOW_COMMENT);
  const hidden = [];
  while (comments.nextNode()) hidden.push(comments.currentNode);
  for (const node of hidden) node.remove();

  const links = [];
  for (const el of content.querySelectorAll('*')) {
    const tag = el.localName;
    if (el.namespaceURI === HTML && tag === 'img') {
      el.replaceWith(el.getAttribute('alt') ?? '');
      continue;
    }
    if (el.namespaceURI !== HTML || !TAGS.has(tag)) {
      el.remove();
      continue;
    }
    const href = tag === 'a' ? el.getAttribute('href') : null;
    const start = tag === 'ol' ? el.getAttribute('start') : null;
    const align = tag === 'th' || tag === 'td' ? el.getAttribute('align') : null;
    for (const name of el.getAttributeNames()) el.removeAttribute(name);
    if (start && /^-?\d{1,9}$/.test(start)) el.setAttribute('start', start);
    if (align && ['left', 'center', 'right'].includes(align)) el.setAttribute('align', align);

    const url = webLink(href);
    if (url) links.push({ el, href, url });
  }

  for (const { el, href, url } of links) {
    el.href = url.href;
    el.className = 'link';
    el.target = '_blank';
    el.rel = 'noopener noreferrer';
    if (linkShowsHost(href, url, el.textContent)) {
      const host = content.ownerDocument.createElement('span');
      host.className = 'link-host';
      host.textContent = '(' + url.host + ')';
      el.after(' ', host);
    }
  }
  return linkReferences(template.innerHTML);
}
