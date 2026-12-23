export const LINK_PREVIEW_ROUTE = '/chat/link-preview';

export const webLink = href => {
  if (typeof href !== 'string' || href.length > 2048 || /[\s\p{Cc}\p{Cf}]/u.test(href)) return null;
  try { const u = new URL(href); return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u : null; } catch { return null; }
};
