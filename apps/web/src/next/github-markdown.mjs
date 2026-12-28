// Only GitHub descriptions and comments use this renderer (threat model row 18).
import { Marked } from 'marked';
import { defaultTreeAdapter, parseFragment } from 'parse5';
import { colouredCode, copyCode, esc, linkShowsHost, webLink } from '../helpers.mjs';
import { linkReferences } from './github-reference.mjs';

const options = { gfm: true, breaks: true, async: false };
const markdown = new Marked(options);
const TAGS = new Set('a b blockquote br code del details em h1 h2 h3 h4 h5 h6 hr i li ol p pre s strong summary table tbody td th thead tr ul'.split(' '));
const UNWRAP = new Set('abbr address article aside big caption center cite col colgroup dd div dl dt figcaption figure font footer header hgroup kbd main mark nav nobr picture q samp section small span strike sub sup tfoot time tt u var wbr'.split(' '));
const DROP = new Set('applet audio base button canvas datalist embed fieldset form frame frameset head iframe input label link math meta meter noembed noframes noscript object optgroup option output param plaintext progress script select source style svg template textarea title track video xmp'.split(' '));
const HTML = 'http://www.w3.org/1999/xhtml';

const MAX_HTML = 128_000;
const BUDGET_EXCEEDED = Symbol('GitHub HTML budget');

function boundedFragment(html) {
  let operations = 0;
  const deadline = performance.now() + 200;
  const limit = operation => (...args) => {
    if (++operations > 32_000 || (operations % 64 === 0 && performance.now() > deadline)) throw BUDGET_EXCEEDED;
    return operation(...args);
  };
  // Charge the data-only tree builder as it works, including the extra work of
  // reopening formatting elements. Browser DOM parsing cannot be interrupted.
  return parseFragment(html, { treeAdapter: {
    ...defaultTreeAdapter,
    createElement: limit(defaultTreeAdapter.createElement),
    createCommentNode: limit(defaultTreeAdapter.createCommentNode),
    appendChild: limit(defaultTreeAdapter.appendChild),
    insertBefore: limit(defaultTreeAdapter.insertBefore),
    detachNode: limit(defaultTreeAdapter.detachNode),
    insertText: limit(defaultTreeAdapter.insertText),
    insertTextBefore: limit(defaultTreeAdapter.insertTextBefore),
    getAttrList: limit(defaultTreeAdapter.getAttrList),
  } });
}

const attribute = (node, name) => node.attrs.find(attr => attr.name === name && !attr.namespace)?.value ?? null;

function appendClean(parent, node, codeMarker, depth) {
  if (depth > 256) throw BUDGET_EXCEEDED;
  if (node.nodeName === '#text') {
    parent.append(node.value);
    return;
  }
  if (node.nodeName === '#comment' && node.data.startsWith(codeMarker)) {
    parent.append(parent.ownerDocument.createComment(node.data));
    return;
  }
  const tag = node.tagName;
  if (node.namespaceURI !== HTML || DROP.has(tag)) return;
  if (tag === 'img') {
    parent.append(attribute(node, 'alt') ?? '');
    return;
  }
  if (!TAGS.has(tag)) {
    if (!UNWRAP.has(tag)) parent.append('<' + tag + '>');
    for (const child of node.childNodes) appendClean(parent, child, codeMarker, depth + 1);
    return;
  }

  const fresh = parent.ownerDocument.createElement(tag);
  parent.append(fresh);
  for (const child of node.childNodes) appendClean(fresh, child, codeMarker, depth + 1);
  if (tag === 'ol') {
    const start = attribute(node, 'start');
    if (start && /^-?\d{1,9}$/.test(start)) fresh.setAttribute('start', start);
  }
  if (tag === 'th' || tag === 'td') {
    const align = attribute(node, 'align');
    if (['left', 'center', 'right'].includes(align)) fresh.setAttribute('align', align);
  }
  if (tag !== 'a') return;
  const href = attribute(node, 'href');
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
  const rendered = renderer.parser(tokens);
  if (rendered.length > MAX_HTML) return null;

  const clean = document.createElement('template');
  try {
    const parsed = boundedFragment(rendered);
    for (const node of parsed.childNodes) appendClean(clean.content, node, codeMarker, 0);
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
