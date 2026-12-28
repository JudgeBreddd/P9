// Only GitHub descriptions use this renderer (threat model row 18).
import { Marked } from 'marked';
import { defaultTreeAdapter, parseFragment } from 'parse5';
import { colouredCode, copyCode, esc, linkShowsHost, webLink } from '../helpers.mjs';
import { linkReferences } from './github-reference.mjs';

const options = { gfm: true, breaks: true, async: false };
const markdown = new Marked(options);
const TAGS = new Set('a b blockquote br code del details em h1 h2 h3 h4 h5 h6 hr i li ol p pre s strike strong sub summary sup table tbody td th thead tr ul'.split(' '));
const UNWRAP = new Set('abbr big cite col colgroup font ins kbd mark nobr picture q samp small span time tt u var wbr'.split(' '));
const BLOCK = new Set('address article aside caption center dd div dl dt figcaption figure footer header hgroup main nav section tfoot'.split(' '));
const canParse = tag => TAGS.has(tag) || UNWRAP.has(tag) || BLOCK.has(tag) || tag === 'img' || tag === 'source';
const HTML = 'http://www.w3.org/1999/xhtml';

const MAX_HTML = 128_000;
const BUDGET_EXCEEDED = Symbol('GitHub HTML budget');

function boundedFragment(html) {
  let operations = 0;
  let depth = 0;
  const treeAdapter = {
    ...defaultTreeAdapter,
    onItemPush() { if (++depth > 32) throw BUDGET_EXCEEDED; },
    onItemPop() { depth--; },
  };
  // Charge tree construction and formatting reconstruction, and limit stack
  // walks even when a token makes no change to the tree.
  for (const method of ['createElement', 'createCommentNode', 'appendChild', 'insertBefore',
    'detachNode', 'insertText', 'insertTextBefore', 'getAttrList']) {
    treeAdapter[method] = (...args) => {
      if (++operations > 16_000) throw BUDGET_EXCEEDED;
      return defaultTreeAdapter[method](...args);
    };
  }
  return parseFragment(html, { treeAdapter });
}

const attribute = (node, name) => node.attrs.find(attr => attr.name === name && !attr.namespace)?.value ?? null;

function lineBreak(parent) {
  if (parent.lastChild && parent.lastChild.nodeName !== 'BR') parent.append(parent.ownerDocument.createElement('br'));
}

function appendClean(parent, node, codeMarker, depth = 0) {
  if (depth > 64) throw BUDGET_EXCEEDED;
  const doc = parent.ownerDocument;
  if (node.nodeName === '#text') return parent.append(node.value);
  if (node.nodeName === '#comment' && node.data.startsWith(codeMarker)) return parent.append(doc.createComment(node.data));
  if (node.namespaceURI !== HTML) return;
  const tag = node.tagName;
  if (tag === 'img') return parent.append(attribute(node, 'alt') ?? '');
  const block = BLOCK.has(tag);
  const draw = TAGS.has(tag);
  if (!draw && !block && !UNWRAP.has(tag)) return;
  if (block) lineBreak(parent);
  const href = tag === 'a' ? attribute(node, 'href') : null;
  const url = href === null ? null : webLink(href);
  const fresh = draw ? parent.appendChild(doc.createElement(tag === 'a' && !url ? 'span' : tag)) : parent;
  for (const child of node.childNodes) appendClean(fresh, child, codeMarker, depth + 1);
  if (block) lineBreak(parent);
  if (tag === 'details' && attribute(node, 'open') !== null) fresh.setAttribute('open', '');
  if (tag === 'ol') {
    const start = attribute(node, 'start');
    if (start && /^-?\d{1,9}$/.test(start)) fresh.setAttribute('start', start);
  }
  if (tag === 'th' || tag === 'td') {
    const align = attribute(node, 'align');
    if (['left', 'center', 'right'].includes(align)) fresh.setAttribute('align', align);
  }
  if (tag !== 'a') return;
  fresh.className = 'link';
  if (!url) {
    if (href !== null) fresh.title = href;
    return;
  }
  fresh.href = url.href;
  fresh.target = '_blank';
  fresh.rel = 'noopener noreferrer';
  if (linkShowsHost(href, url, fresh.textContent)) {
    const host = doc.createElement('span');
    host.className = 'link-host';
    host.textContent = '(' + url.host + ')';
    parent.append(' ', host);
  }
}

export function githubMarkdown(text) {
  // Plain or over-budget content uses the existing Markdown view.
  if (text.length > MAX_HTML || !text.includes('<')) return null;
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
  // Keep unsupported tag spellings visible, including raw-text tags that
  // would otherwise consume prose. Only appendClean decides what becomes live.
  const rendered = renderer.parser(tokens).replace(/<\/?([a-z][^\t\n\f\r />]*)/gi,
    (tag, name) => canParse(name.toLowerCase()) ? tag : tag.replaceAll('<', '&lt;'));
  if (rendered.length > MAX_HTML) return null;

  const clean = document.createElement('template');
  try {
    const parsed = boundedFragment(rendered);
    for (const node of parsed.childNodes) appendClean(clean.content, node, codeMarker);
  } catch (error) {
    if (error === BUDGET_EXCEEDED) return null;
    throw error;
  }
  const html = linkReferences(clean.innerHTML);
  if (!code.length) return () => html;
  return () => html.replace(new RegExp('<!--' + codeMarker + '(\\d+)-->', 'g'), (_, i) => {
    const token = code[Number(i)];
    return copyCode(colouredCode(token) || '<pre><code>' + esc(token.text.replace(/\n$/, '')) + '\n</code></pre>');
  });
}
