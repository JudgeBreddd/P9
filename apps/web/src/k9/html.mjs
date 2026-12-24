// Escape text for HTML text and quoted attributes. Widgets build HTML strings, so everything from P9 goes through this.
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => MAP[c]);
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
