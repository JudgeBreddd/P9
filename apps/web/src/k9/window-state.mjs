// Shared window state for desktop, phone, and Bento: distinguishes a reset window ("new window") from an active percentage.
export const windowState = (w, now = Date.now()) => {
  if (!w || !Number.isFinite(w.usedPercent)) return null;
  const fresh = !!w.resetsAt && w.resetsAt <= now;
  return { fresh, used: fresh ? 0 : Math.min(100, Math.max(0, w.usedPercent)), label: fresh ? 'new window' : null };
};
