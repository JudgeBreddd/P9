// The file editor's text, for browser tests: CodeMirror draws each line as its own element, and only the lines near the
// screen of a long file, so this reads a short file whole and a long one's drawn part. want: whether the text is that.
const read = (want) => {
  const box = document.querySelector('[data-slot="file-text"]');
  const text = box && [...box.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n');
  return want === null ? text : text === want;
};
export async function fileText(page) {
  await page.locator('[data-slot="file-text"]').waitFor();
  return page.evaluate(read, null);
}
export const fileTextIs = (page, want, options = { timeout: 15000 }) => page.waitForFunction(read, want, options)
  .catch(async (e) => { throw new Error('the file editor shows ' + JSON.stringify(await page.evaluate(read, null)) + ', not ' + JSON.stringify(want), { cause: e }); });
// Puts words in place of the open file's text (its locator). fill selects the text behind the editor's back: an editor that draws
// again before it hears of that, as when a file's colours arrive, puts its cursor back at the start, and the words land before
// the old text. Ctrl A goes through the editor, as a user's does.
export const fillFile = async (text, words) => { await text.press('ControlOrMeta+a'); await text.fill(words); await fileTextIs(text.page(), words); };
export const fileReadOnly = (page) => page.locator('[data-slot="file-text"][contenteditable="false"][aria-readonly="true"]').count().then((n) => n === 1);
