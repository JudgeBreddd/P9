// Pets, shared by the old screen (cards-modal.mjs, settings-view.mjs) and /next (next/pets.tsx, a lazy chunk): a sheet's
// look, one frame drawn, and the words Settings shows. A sheet is 8 x 9 frames of 192 x 208.
export const PET_W = 192, PET_H = 208;
export const PET_WHY = { name: 'its folder name must be lowercase letters, digits and dashes', invalid: 'it is not a petdex pet (pet.json and a sheet)', exists: 'a pet with that name is already in P9', command: 'paste the install command from petdex.dev', unknown: 'petdex.dev has no pet by that name', offline: 'petdex.dev could not be reached' };
// Settings' words, in both screens.
export const PETS = {
  info: 'A small animated character (a petdex pet) that shows while an agent works, in place of the spinner, in each chat.',
  show: 'Off: chats show no pet.',
  size: 'How big the pets are in this focus mode.',
  perFocus: 'Show, size and positions stay per focus.',
  drag: 'Drag a pet to move it.',
};
// A pet's sheet, decoded, with how many frames each of its 9 rows holds; null when it cannot be loaded.
export async function petLook(name) {
  const pet = await window.p9.loadPet(name).catch(() => null), img = new Image();
  if (pet) { img.src = pet.sprite; await img.decode().catch(() => {}); }
  if (img.naturalWidth < 8 * PET_W) return null;
  // A CPU-backed canvas and only the alpha bytes looked at: the scan runs on the window's main thread.
  const cv = new OffscreenCanvas(img.naturalWidth, img.naturalHeight), g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const seen = d => { for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; };
  const frames = row => { let n = 0; while (n < 8 && seen(g.getImageData(n * PET_W, row * PET_H, PET_W, PET_H).data)) n++; return n || 1; };
  return { img, displayName: pet.displayName, rows: Array.from({ length: 9 }, (_, row) => frames(row)) };
}
// One frame of the rows asked for ('6', or '3,0' for a wave then idle), the nth tick of their sequence.
export function drawFrame(g, look, rows, n) {
  const seq = rows.split(',').flatMap(row => Array.from({ length: look.rows[row] }, (_, i) => [+row, i])), [row, i] = seq[n % seq.length];
  g.clearRect(0, 0, PET_W, PET_H); g.drawImage(look.img, i * PET_W, row * PET_H, PET_W, PET_H, 0, 0, PET_W, PET_H);
}
