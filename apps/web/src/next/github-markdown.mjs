// Only GitHub descriptions and comments use this renderer (threat model row 18).
import { Marked } from 'marked';
import { colouredCode, copyCode, esc, linkShowsHost, webLink } from '../helpers.mjs';
import { linkReferences } from './github-reference.mjs';

const options = { gfm: true, breaks: true, async: false };
const markdown = new Marked(options);
const TAGS = new Set('a b blockquote br code del details em h1 h2 h3 h4 h5 h6 hr i li ol p pre s strong summary table tbody td th thead tr ul'.split(' '));
const UNWRAP = new Set('abbr address article aside big caption center cite col colgroup dd div dl dt figcaption figure font footer header hgroup kbd main mark nav nobr picture q samp section small span strike sub sup tfoot time tt u var wbr'.split(' '));
const DROP = new Set('applet audio base button canvas datalist embed fieldset form frame frameset head iframe input label link math meta meter noembed noframes noscript object optgroup option output param plaintext progress script select source style svg template textarea title track video xmp'.split(' '));
const HTML = 'http://www.w3.org/1999/xhtml';

function withinBudget(text) {
  if (text.length > 128_000) return false;
  const boundaries = (text.match(/</g) ?? []).length;
  if (boundaries > 5_000) return false;
  // The HTML tree builder can reconstruct open formatting elements at later
  // boundaries, including formatting that our output allowlist excludes.
  const formatting = (text.match(/<(?:a|b|big|code|em|font|i|nobr|s|small|strike|strong|tt|u)(?=[\t\n\f\r />])/gi) ?? []).length;
  return boundaries * formatting <= 16_000;
}

function appendClean(parent, node, codeMarker) {
  if (node.nodeType === Node.TEXT_NODE) {
    parent.append(node.data);
    return;
  }
  if (node.nodeType === Node.COMMENT_NODE && node.data.startsWith(codeMarker)) {
    parent.append(parent.ownerDocument.createComment(node.data));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE || node.namespaceURI !== HTML || DROP.has(node.localName)) return;
  const tag = node.localName;
  if (tag === 'img') {
    parent.append(node.getAttribute('alt') ?? '');
    return;
  }
  if (!TAGS.has(tag)) {
    if (!UNWRAP.has(tag)) parent.append('<' + tag + '>');
    for (const child of node.childNodes) appendClean(parent, child, codeMarker);
    return;
  }

  const fresh = parent.ownerDocument.createElement(tag);
  parent.append(fresh);
  for (const child of node.childNodes) appendClean(fresh, child, codeMarker);
  if (tag === 'ol') {
    const start = node.getAttribute('start');
    if (start && /^-?\d{1,9}$/.test(start)) fresh.setAttribute('start', start);
  }
  if (tag === 'th' || tag === 'td') {
    const align = node.getAttribute('align');
    if (['left', 'center', 'right'].includes(align)) fresh.setAttribute('align', align);
  }
  if (tag !== 'a') return;
  const href = node.getAttribute('href');
  const url = webLink(href);
  if (!url) return;
  fresh.href = url.href;
  fresh.className = 'link';
  fresh.target = '_blank';
  fresh.rel = 'noopener noreferrer';
  if (linkShowsHost(href, url, fresh.textContent)) {
    const host = parent.ownerDocument.createElement('span');
    host.className = 'link-host';
    host.textContent = '(' + url.host + ')';
    parent.append(' ', host);
  }
}

export function githubMarkdown(text) {
  // Plain or over-budget content uses the existing Markdown view.
  if (!text.includes('<') || !withinBudget(text)) return null;
  const tokens = markdown.lexer(text);
  let hasHtml = false;
  markdown.walkTokens(tokens, token => { if (token.type === 'html') hasHtml = true; });
  if (!hasHtml) return null;

  // Comments generated here keep fenced code in place through sanitization.
  // A per-render nonce keeps source comments from naming a code block.
  const codeMarker = 'p9-code-' + crypto.getRandomValues(new Uint32Array(4)).join('-') + ':';
  const code = [];
  const renderer = new Marked({ ...options, renderer: {
    image: t => esc(t.text),
    checkbox: t => t.checked ? '☑ ' : '☐ ',
    code: t => '<!--' + codeMarker + (code.push(t) - 1) + '-->\n',
  } });
  const rendered = renderer.parser(tokens);
  if (!withinBudget(rendered)) return null;

  // A template's document is inert, including resource loads and custom elements.
  const parsed = document.createElement('template');
  parsed.innerHTML = rendered;
  const clean = document.createElement('template');
  for (const node of parsed.content.childNodes) appendClean(clean.content, node, codeMarker);
  const html = linkReferences(clean.innerHTML);
  if (!code.length) return () => html;
  return () => html.replace(new RegExp('<!--' + codeMarker + '(\\d+)-->', 'g'), (_, i) => {
    const token = code[Number(i)];
    return copyCode(colouredCode(token) || '<pre><code>' + esc(token.text.replace(/\n$/, '')) + '\n</code></pre>');
  });
}
