// Item 19 (threat model row 65): the artifact frame's runtimes, into apps/web/dist/frame/ after Astro's build (which empties
// dist). The page fetches them from its own origin and hands them to the frame as text, so the frame needs no network:
// mermaid.js (Mermaid's own browser build), react.js (React and ReactDOM as globals, bundled here) and typescript.js
// (TypeScript's browser build, which turns a React artifact's JSX into plain JavaScript inside the frame), and charts.js
// (d3's own browser build, the window.d3 a visual asks for with <script src="p9:charts">: the d3 Mermaid already depends on,
// so P9 adds no package; line, bar, area and heatmap charts all draw with it).
import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { rolldown } from 'rolldown';

const root = fileURLToPath(new URL('../', import.meta.url)), out = path.join(root, 'apps', 'web', 'dist', 'frame');
const require = createRequire(import.meta.url);
await mkdir(out, { recursive: true });
await copyFile(path.join(path.dirname(require.resolve('mermaid/package.json')), 'dist', 'mermaid.min.js'), path.join(out, 'mermaid.js'));
await copyFile(require.resolve('typescript/lib/typescript.js'), path.join(out, 'typescript.js'));
const d3 = createRequire(require.resolve('mermaid/package.json')).resolve('d3'); // d3/src/index.js: its exports hide package.json
await copyFile(path.join(path.dirname(d3), '..', 'dist', 'd3.min.js'), path.join(out, 'charts.js'));
const build = await rolldown({ input: path.join(root, 'apps', 'web', 'src', 'frame-react.mjs'), platform: 'browser', transform: { define: { 'process.env.NODE_ENV': '"production"' } } });
await build.write({ file: path.join(out, 'react.js'), format: 'iife', minify: true, codeSplitting: false });
await build.close();
