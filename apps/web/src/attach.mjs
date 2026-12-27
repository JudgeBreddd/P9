// The paperclip, paste, drop and the phone's + (P8, A2 step 1): what a person attaches, read and checked before sending.
// Out of helpers.mjs so the desktop shell loads it on the first attach or send, not at startup (next-bundle budget).
import { IMG_OK, MAX_IMAGES, MAX_FILES, MAX_SENT } from './helpers.mjs';
export { MAX_IMAGES, MAX_FILES, MAX_SENT };
// An image a person attaches (threat model row 20; the daemon checks the same limits): desktop paperclip, paste and drop,
// and the phone's + (P8). Over 1568 px or near 2 MB it is scaled to a JPEG; still over 2 MB, refused with the reason.
export const MAX_IMAGE = 2 * 1024 * 1024;
const base64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
const scaleOf = bmp => Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
// Each bitmap is closed once used: a phone's photo is about 48 MB decoded, and the browser frees it only when it collects it.
const jpegOf = bmp => {
  const k = scaleOf(bmp), c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k)); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
};
// An iPhone photo can arrive as HEIC, which is not a picture an agent is sent: made a JPEG where the browser can read it
// (Safari can). Elsewhere it stays the file it is, and the caller says so.
export const isHeic = file => /^image\/hei[cf]/i.test(file.type) || (!file.type && /\.hei[cf]$/i.test(file.name));
export const fromHeic = async file => {
  try { return new File([await jpegOf(await createImageBitmap(file))], file.name.replace(/\.hei[cf]$/i, '') + '.jpg', { type: 'image/jpeg' }); }
  catch { return file; }
};
export async function readImage(file) {
  if (!IMG_OK.includes(file.type)) throw new Error('PNG, JPEG, GIF or WebP only');
  let blob = file, mimeType = file.type;
  const bmp = await createImageBitmap(file);
  if (scaleOf(bmp) < 1 || file.size > MAX_IMAGE * 3 / 4) { blob = await jpegOf(bmp); mimeType = 'image/jpeg'; } else bmp.close();
  const data = await base64(blob);
  if (data.length > MAX_IMAGE) throw new Error('still over 2 MB after scaling');
  return { mimeType, data, name: file.name };
}
// A2 step 1: any other file goes as a file (SECURITY.md § Files you send in a chat; the daemon checks the same limits). It is
// saved in that chat's own folder, where its agent can open, edit and save it. Four photos and four files a message, a file
// up to 6 MiB (8 MiB as sent), and the whole message under the 12 MiB body limit. Attached items carry file: true.
export const MAX_FILE = 8 * 1024 * 1024;
export const attachFull = (file, list) => { const photo = IMG_OK.includes(file.type); return list.filter(a => !a.file === photo).length >= (photo ? MAX_IMAGES : MAX_FILES) ? `Four ${photo ? 'images' : 'files'} a message at most` : ''; };
// The daemon's file-name rule (apps/server/chat.mjs fileName and DEVICE; keep the two alike), so a name it would refuse is refused when
// attached, with the reason, not after the send.
const NAME_BAD = /[\x00-\x1f/\\:*?"<>|]|[. ]$|^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$) *(\.|$)/i;
export const tooBig = (got, list) => list.reduce((n, a) => n + a.data.length, got.data.length) > MAX_SENT ? 'with the others it would be over 12 MiB, the most one message can carry' : '';
// A file over 6 MiB does not ride the message: it is kept as the File (big, data '') and, at send, goes to the chat's own folder
// on the machine its agent runs on, in pieces (POST /chat/:id/upload: over the tunnel from the desktop app, over HTTP from the
// phone's /next); the message then names the saved file. small: the caller cannot send that way (no sendBigFiles). The old phone
// page keeps its attached files in its own store, which holds no File, so there a file stays up to 6 MiB.
export const MAX_BIG = 512 * 1024 * 1024;
export async function readAttachment(file, list, small = false) {
  if (!IMG_OK.includes(file.type) && (NAME_BAD.test(file.name) || new TextEncoder().encode(file.name).length > 200)) throw new Error('its name cannot have / \\ : * ? " < > |, end in a dot or space, be over 200 bytes or be a Windows device name such as CON; rename it and attach it again');
  if (!IMG_OK.includes(file.type) && file.size > MAX_FILE * 3 / 4) {
    if (small) throw new Error('over 6 MiB, the most this page can send; the P9 desktop app sends files up to 512 MiB');
    if (file.size > MAX_BIG) throw new Error('over 512 MiB, the most a file can be');
    return { file: true, name: file.name, size: file.size, big: file, data: '', ...(file.type && { mimeType: file.type }) };
  }
  const got = IMG_OK.includes(file.type) ? await readImage(file) : { file: true, name: file.name, data: await base64(file), ...(file.type && { mimeType: file.type }) };
  const big = tooBig(got, list); if (big) throw new Error(big);
  return got;
}
// What POST /chat/:id/prompt takes: photos as images, the rest as files, a big file as the { file, size } its upload saved.
export const attachBody = list => {
  const images = [...list.filter(a => !a.file).map(({ mimeType, data }) => ({ mimeType, data })), ...list.filter(a => a.sent).map(a => a.sent)];
  const files = list.filter(a => a.file && !a.big).map(({ name, data, mimeType }) => ({ name, data, ...(mimeType && { mimeType }) }));
  return { ...(images.length && { images }), ...(files.length && { files }) };
};
// Before the prompt: each big file not sent yet goes up, once. upload(payload) is the transport's 'upload' call for this chat,
// answering { status, body }. Its saved name stays on it (sent), so a refused message sent again names the same file. Answers
// null, or the failed reply, which the caller treats as the send's refusal (the message and its files go back in the box).
const PIECE = 1024 * 1024; // ponytail: 1 MiB a call keeps a slow phone link well inside a request's idle timeout; 512 calls at most
const piece64 = async blob => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
async function sendBig(a, upload, landed) {
  const id = crypto.randomUUID();
  for (let offset = 0, again = 0; offset < a.size;) {
    const r = await upload({ upload: id, offset, data: await piece64(a.big.slice(offset, offset + PIECE)) });
    if (r?.status === 200 && r.body?.size > offset) { offset = r.body.size; again = 0; landed(offset); continue; }
    if (r?.status === 409 && r.body?.error === 'offset' && Number.isSafeInteger(r.body.size) && again++ < 2) { offset = r.body.size; continue; } // a lost answer: go on from what landed
    return r ?? {};
  }
  return upload({ upload: id, name: a.name, bytes: a.size });
}
// share(n): the whole percent of every big file's bytes landed so far, after each piece (Sending… n%).
export async function sendBigFiles(list, upload, share = () => {}) {
  const big = list.filter(x => x.big && !x.sent), total = big.reduce((n, a) => n + a.size, 0);
  for (let i = 0, before = 0; i < big.length; before += big[i++].size) {
    const a = big[i], r = await sendBig(a, upload, at => share(Math.floor((before + at) * 100 / total))).catch(() => ({ status: 0, body: { error: 'file-unreadable', message: a.name + ' could not be read; attach it again.' } }));
    if (r?.status !== 200) return r ?? {};
    a.sent = { file: r.body.file, size: r.body.size };
  }
  return null;
}
// The desktop's send with files, here so the startup JS does not carry it: big files up first (s.sendShare is the working row's
// "Sending… n%", render redraws it), then the prompt with the rest. call(action, payload) is liveChat.call, which toasts a
// daemon refusal; a file that could not be read is toasted here. Answers the failed reply or the prompt's.
export async function promptWith(s, list, body, call, render, toast) {
  try {
    const failed = await sendBigFiles(list, p => call('upload', { id: s.id, ...p }), n => { s.sendShare = 'Sending… ' + n + '%'; render(); });
    if (failed?.status === 0) toast({ kind: 'chat', txt: failed.body.message, level: 'bad' }, true);
    return failed ?? await call('prompt', { ...body, ...attachBody(list) });
  } finally { s.sendShare = null; }
}
