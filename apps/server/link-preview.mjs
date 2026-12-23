import { MIMEType } from 'node:util';
import { parse } from 'parse5';
import { webLink } from '../../packages/protocol/web-link.mjs';

const MAX_BYTES = 64 * 1024;
const MAX_REDIRECTS = 3;
const MAX_IN_FLIGHT = 4;
const MAX_CACHED = 256;
const REDIRECT = new Set([301, 302, 303, 307, 308]);

function charset(contentType) {
  try { return new MIMEType(contentType).params.get('charset'); } catch { return null; }
}

function decoderFor(label) {
  if (!label) return null;
  try { return new TextDecoder(label); } catch { return null; }
}

function readHead(html) {
  const doc = parse(html, { sourceCodeLocationInfo: true });
  return doc.childNodes.find(node => node.tagName === 'html')?.childNodes.find(node => node.tagName === 'head');
}

async function readTitle(body, contentType) {
  const reader = body.getReader();
  const bytes = new Uint8Array(MAX_BYTES);
  let length = 0;
  try {
    while (length < MAX_BYTES) {
      const { value, done } = await reader.read();
      if (done) break;
      const part = value.subarray(0, MAX_BYTES - length);
      bytes.set(part, length);
      length += part.length;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const html = bytes.subarray(0, length);
  const decoder = decoderFor(charset(contentType));
  let head = readHead((decoder ?? new TextDecoder()).decode(html));
  if (!decoder) {
    for (const node of head?.childNodes ?? []) {
      if (node.tagName !== 'meta' || node.sourceCodeLocation.endOffset > 1024) continue;
      const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
      const label = attrs.charset ?? (attrs['http-equiv']?.toLowerCase() === 'content-type' ? charset(attrs.content) : null);
      const declared = decoderFor(label);
      if (!declared) continue;
      if (declared.encoding !== 'utf-8') head = readHead(declared.decode(html));
      break;
    }
  }
  const title = head?.childNodes.find(node => node.tagName === 'title');
  if (!title?.sourceCodeLocation?.endTag) return '';
  return title.childNodes.map(node => node.value ?? '').join('').replace(/[\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

async function fetchPreview(url) {
  const signal = AbortSignal.timeout(3000);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(url, { method: 'GET', redirect: 'manual', credentials: 'omit', signal });
    const contentType = response.headers.get('content-type') ?? '';
    if (response.ok && /^text\/html(?:\s*;|$)/i.test(contentType) && response.body) {
      const title = await readTitle(response.body, contentType);
      return title ? { title, site: url.hostname } : null;
    }
    void response.body?.cancel().catch(() => {});
    const location = response.headers.get('location');
    if (!REDIRECT.has(response.status) || !location || hop === MAX_REDIRECTS) return null;
    url = webLink(new URL(location, url).href);
    if (!url) return null;
  }
  return null;
}

export function linkPreviews() {
  const cache = new Map();
  const pending = new Map();
  return async (url) => {
    url.hash = '';
    const key = url.href;
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.preview;
    if (pending.has(key)) return pending.get(key);
    if (pending.size >= MAX_IN_FLIGHT) return null;

    const result = fetchPreview(url).catch(() => null).then(preview => {
      pending.delete(key);
      cache.delete(key);
      if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
      cache.set(key, { preview, expires: Date.now() + (preview ? 30 : 2) * 60_000 });
      return preview;
    });
    pending.set(key, result);
    return result;
  };
}
