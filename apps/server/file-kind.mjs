// A file's kind and the name desktop main saves a server file's copy under. Kept apart from path-links.mjs so desktop
// main can import copyName without packages/files: that loads node:ffi on Windows, which Electron's Node does not have,
// and the window then never opens (beta.35 to beta.37).
import path from 'node:path';
import { DEVICE, portableName } from './mission-fields.mjs';

// Documents and media a default app only shows or plays: the only kinds a click hands to another app. Formats that can
// carry macros (doc, xls, ppt, docm...) are left out. Everything else that is not a picture, svg or pdf is 'text' and opens
// in P9's editor (a binary one shows as not readable), so a script type nobody listed never reaches an app that runs it.
const DOCUMENT = /^(docx|xlsx|pptx|odt|ods|odp|odg|rtf|epub|mp3|wav|ogg|oga|flac|m4a|aac|opus|mp4|m4v|webm|mkv|mov|avi|ttf|otf|woff2?|zip|7z|tar|gz|tgz|bz2|xz)$/;
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
// What a click does with it: image and svg show as pictures, pdf in P9's viewer, a folder in the file list, a listed
// document or media file in the default app of the device that clicked, and anything else as words in the editor.
export function kindOf(file, isDirectory) {
  if (isDirectory) return 'dir';
  const name = path.basename(file).toLowerCase(), ext = name.includes('.') ? name.split('.').pop() : name;
  return IMAGE.has(ext) ? 'image' : ext === 'svg' ? 'svg' : ext === 'pdf' ? 'pdf' : DOCUMENT.test(ext) ? 'other' : 'text';
}
// The name desktop main saves a server file's copy under (main.mjs fromServer), or null: the server's name and kind are
// only its word, so the kind is worked out here again from the name, and a name Windows cannot hold (report 10:30.pdf,
// what?.docx) is saved with _ for each such character and a leading dot, and with _ in front of a device name (con.pdf).
export function copyName(name, type) {
  const clean = typeof name === 'string' ? path.basename(name).replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, '_').replace(/^\./, '_').replace(DEVICE, '_$&') : '';
  return (type === 'pdf' || type === 'other') && portableName(clean) && kindOf(clean) === type ? clean : null;
}
