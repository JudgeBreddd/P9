// DUWOP theme (@duwop/theme). Each theme is a set of colour tokens in duwop.css, selected by data-theme on <html>.

import { duwopConfig } from "./duwop-config";

export type Theme = {
  id: string;
  name: string;
  note: string;
  /** true / false for a fixed look; "both" for themes with a light and a dark look (the mode picks). */
  dark: boolean | "both";
  /** Font id this theme looks best with. Not used by P9. */
  font?: string;
  /** Effect ids this theme looks best with. Not used by P9. */
  effects?: string[];
  /** A font for page titles. Not used by P9. */
  display?: string;
};

const themes: Theme[] = [
  { id: "duskwood", name: "Duskwood", note: "Gold on deep ink. The house look.", dark: true },
  { id: "midnight", name: "Midnight", note: "Electric blue, after dark.", dark: true },
  { id: "daylight", name: "Daylight", note: "Light mode.", dark: false },
  {
    id: "linen",
    name: "Linen",
    note: "Scandi neutrals: oat, clay and sage.",
    dark: false,
    font: "outfit",
    display: "Fraunces",
  },
];

/** The core themes plus this app's add-on themes (extraThemes in duwop-config, e.g. @duwop/gods). */
const allThemes: Theme[] = [...themes, ...(duwopConfig.extraThemes ?? [])];

/** The themes this app lets users pick (lib/duwop-config.ts). */
export const allowedThemes = () =>
  duwopConfig.themes === "all" ? allThemes : allThemes.filter((t) => duwopConfig.themes.includes(t.id));
