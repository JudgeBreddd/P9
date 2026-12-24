// This app's DUWOP settings (@duwop/theme). The one file an app edits: which look new visitors get,
// and which themes its users may pick. Theme ids are listed in ./theme.ts.

import { commandCenter } from "./command-center";
import { gods } from "./gods";
import { aphrodite } from "./aphrodite";
import { eventHorizonAzure } from "./event-horizon-azure";
import type { Theme } from "./theme";

export const duwopConfig: {
  /** What a first-time visitor sees. */
  defaultLook: { theme: string; effects: string[]; amoled: boolean; font: string };
  /** Theme ids users may pick, or "all". */
  themes: string[] | "all";
  /** Themes from add-on packs (e.g. @duwop/gods: extraThemes: gods), offered after the core ones. */
  extraThemes?: Theme[];
} = {
  defaultLook: { theme: "event-horizon-prime", effects: ["underglow", "motion", "shine"], amoled: true, font: "spacegrotesk" },
  themes: "all",  // every DUWOP theme, not a subset
  extraThemes: [...commandCenter, ...gods, ...aphrodite, ...eventHorizonAzure],
};
