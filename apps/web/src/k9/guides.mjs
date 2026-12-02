// K9's snap guides are DUWOP's bento guides (src/bento/guides.mjs, a byte copy), drawn with K9's class names (k9-guide,
// k9-size, k9-moving, --k9-cw) so k9.css styles them. K9's board has 2 columns per unit (half sizes), so the badge
// reads "3.5 × 3".
import { attachGuides as attach } from './bento/guides.mjs';

export const attachGuides = (grid, gridEl) => attach(grid, gridEl, 'k9', 2);
