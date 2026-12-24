// The saved drafts list, read at startup for the Drafts button's count. The menu that shows it (drafts.mjs) loads when opened:
// a static import of that file would put the menu's code back into /next's startup JS.
// Quotes a draft carries: text and comment, and a file chip's path; anything else is dropped.
const okQuotes = q => Array.isArray(q) ? q.filter(x => typeof x?.text === 'string' && x.text).map(x => ({ text: x.text, comment: typeof x.comment === 'string' ? x.comment : '', ...(typeof x.file === 'string' && x.file ? { file: x.file } : {}) })) : undefined;
export const readDrafts = key => { try { const d = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(d) ? d.filter(x => typeof x?.text === 'string' && (x.text || okQuotes(x.quotes)?.length)).map(x => ({ ...x, quotes: okQuotes(x.quotes) })) : []; } catch { return []; } };
