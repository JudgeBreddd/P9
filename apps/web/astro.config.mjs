import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  output: 'static',
  build: { inlineStylesheets: 'never' },
  integrations: [react()],
  vite: {
    plugins: [tailwindcss()],
    // Fonts always ship as files: the desktop app's pages allow fonts only from 'self', so a small subset Vite would
    // inline as a data: URL (one a chat's symbols load) is blocked and its glyphs fall back.
    build: { assetsInlineLimit: (file) => (file.endsWith('.woff2') ? false : undefined) },
    resolve: {
      alias: {
        cn: fileURLToPath(new URL('./src/lib/utils.ts', import.meta.url)),
        '@radix-ui/react-dialog': fileURLToPath(new URL('./src/lib/no-radix-dialog.mjs', import.meta.url)),
      },
    },
  },
});
