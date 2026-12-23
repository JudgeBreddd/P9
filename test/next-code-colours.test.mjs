// Code colours (next.css --code-*): one colour per meaning in code blocks and Markdown fences, readable on the block in
// every look checked, ANSI's own names kept, and the language logo in the header.
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, LIST, chunk, ev, openDist } from './next-live-shared.mjs';

const fence = (lang, code) => '```' + lang + '\n' + code + '\n```';
const PY = '# total of a cart\ndef total(items, rate=1.5):\n    print("sum", items)\n    return sum(items) * rate + 2';
const TS = '// cart\nfunction ok(x: unknown): asserts x {}\nexport class Cart {\n  total(n: number): string {\n    const sum = n * 100\n    this.items.push(sum)\n    return format({ unit: "cents", sum })\n  }\n}';
const REPLY = [fence('python', PY), fence('typescript', TS), fence('diff', '-old line\n+new line'),
  fence('ansi', '\u001b[31mfail\u001b[0m \u001b[32mpass\u001b[0m \u001b[36mnote\u001b[0m'), fence('rust', 'fn main() {}'), fence('go', 'func main() {}'),
  fence('elixir', 'defmodule A do end'),
  fence('json', '{ "sku": 2 }'), fence('css', '@media screen and (min-width: 40rem) {\n  .a { -webkit-box-orient: vertical; display: flex }\n}\n@supports (display: grid) or (not (color: red)) {}'),
  fence('jsx', 'const a = <p className="x">hi</p>'), '- in a list:\n\n  ```python\n  def one():\n      return 1\n  ```'].join('\n\n');

// Each word's colour and its contrast on the block behind it, painted on a canvas so oklch and color-mix read as drawn.
const words = (block) => block.evaluate((el) => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const paint = (layers) => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 1, 1); for (const c of layers) { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); } return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const light = (rgb) => rgb.map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  return [...el.querySelectorAll('code span[style], code span[class^="cc-"]')].filter((s) => s.textContent.trim() && !s.querySelector('span')).map((s) => {
    const under = [];
    for (let n = s; n; n = n.parentElement) under.unshift(getComputedStyle(n).backgroundColor);
    const colour = getComputedStyle(s).color, back = paint(under), ink = paint([...under, colour]);
    const [hi, lo] = [light(ink), light(back)].sort((a, b) => b - a);
    return { text: s.textContent.trim(), cls: s.className, colour, rgb: ink, ratio: (hi + 0.05) / (lo + 0.05) };
  });
});
const of = (list, text) => { const w = list.find((x) => x.text === text); assert.ok(w, `no token ${text} in ${list.map((x) => x.text).join(' | ')}`); return w; };

test('/next code colours: one colour per meaning, readable in each look, ANSI names kept, and a language logo', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const history = [ev(1, A, 'user', { text: 'Show me' }), chunk(2, A, REPLY), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  for (const [say, width] of [['desktop', 1280], ['phone', 390]]) {
    const page = await browser.newPage({ viewport: { width, height: 1800 } });
    await page.addInitScript(({ LIST, history }) => {
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter((e) => body.only.includes(e.conversation)), cursor: 3 } };
        return new Promise(() => {});
      } };
    }, { LIST, history });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const md = page.locator('[data-reply] [data-md]'), blocks = md.locator('[data-slot="code-block"]');
    const [py, ts, diff, ansi, rust, go, other, json, css, jsx] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => blocks.nth(i));
    for (const b of [py, ts, diff, ansi, rust, go, json, css, jsx]) await b.locator('code span[style*="--shiki"]').first().waitFor({ timeout: 15000 });
    await md.locator('li code .cc-keyword').first().waitFor({ timeout: 15000 });

    // The logo sits in the header of a language that has one; any other block shows its name alone.
    for (const b of [py, ts, rust, go]) await b.locator('[data-slot="code-logo"]').waitFor({ timeout: 10000 });
    for (const b of [diff, ansi, other]) assert.equal(await b.locator('[data-slot="code-logo"]').count(), 0);

    for (const [look, theme] of [['p9', ''], ['duskwood', 'duskwood'], ['azure', 'p9-event-horizon-azure']]) {
      await page.evaluate((id) => { if (id) document.documentElement.dataset.theme = id; else delete document.documentElement.dataset.theme; }, theme);
      await page.waitForTimeout(300);
      const p = await words(py), s = await words(ts), j = await words(json), c = await words(css), x = await words(jsx), d = await words(diff), a = await words(ansi), l = await words(md.locator('li'));
      for (const w of [...p, ...s, ...j, ...c, ...x, ...d, ...a, ...l]) assert.ok(w.ratio >= 4.5, `${look}: ${w.text} reads at ${w.ratio.toFixed(2)}:1 (${w.colour})`);
      const text = await py.evaluate((el) => getComputedStyle(el).color);
      const kinds = [of(p, 'def').colour, of(p, 'total').colour, of(p, '"sum"').colour, of(p, '1.5').colour];
      assert.equal(new Set([...kinds, text]).size, 5, `${look}: keyword, function, string, number and text are five colours: ${[...kinds, text]}`);
      // The same meaning is the same colour in TypeScript, and in the fence inside a list (the other colouring path).
      assert.equal(of(s, 'class').colour, kinds[0]);
      assert.equal(of(s, 'format').colour, kinds[1]);
      assert.equal(of(s, '"cents"').colour, kinds[2]);
      assert.equal(of(s, '100').colour, kinds[3]);
      assert.equal(of(l, 'def').colour, kinds[0]);
      assert.equal(of(l, '1').colour, kinds[3]);
      // Words the Shiki theme's own, narrower rules would claim: self is a keyword, word operators are keywords, and keys,
      // prefixed properties and attribute names are plain.
      assert.equal(of(s, 'this').colour, kinds[0], `${look}: this`);
      assert.equal(of(s, 'asserts').colour, kinds[0], `${look}: asserts`);
      assert.equal(of(c, 'and').colour, kinds[0], `${look}: and`);
      assert.equal(of(c, 'or').colour, kinds[0], `${look}: or, in @supports`);
      for (const [list, part] of [[j, 'sku'], [c, '-webkit-box-orient'], [x, 'className']]) {
        const w = list.find((y) => y.text.includes(part));
        assert.equal(w?.colour, text, `${look}: ${part} is a plain name: ${list.map((y) => y.text + ' ' + y.colour).join(' | ')}`);
      }
      // Added is green and removed red; ANSI's red, green and cyan stay apart and true.
      const [removed, added] = [of(d, '-old line').rgb, of(d, '+new line').rgb];
      assert.ok(removed[0] > removed[1] && added[1] > added[0], `${look}: removed ${removed} red, added ${added} green`);
      const [fail, pass, note] = ['fail', 'pass', 'note'].map((w) => of(a, w).rgb);
      assert.ok(fail[0] > fail[1] && fail[0] > fail[2], `${look}: ANSI red ${fail}`);
      assert.ok(pass[1] > pass[0] && pass[1] > pass[2], `${look}: ANSI green ${pass}`);
      assert.ok(note[2] > note[0] && note[1] > note[0], `${look}: ANSI cyan ${note}`);
      assert.notEqual(of(a, 'pass').colour, of(a, 'note').colour);
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT code-colours-${say}-${look} ` + (await page.locator('[data-reply]').screenshot()).toString('base64'));
    }
    await page.close();
  }
});
