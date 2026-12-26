// Dev Focus's editor server in the installers (threat model row 52): the pinned download, kept in .build and checked
// each time, and its notice. The app installs it from this copy into P9's folder on its first start, or on the first after an
// update when it is missing there, and checks the same SHA-256 again (main.mjs editorCopy). package.json's extraResources
// names the file for each system.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
export async function carryEditor(build, [url, hash]) {
  const file = path.join(build, 'editor', 'reh.tar.gz'), kept = await readFile(file).catch(() => null);
  if (!kept || sha(kept) !== hash) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`editor-download-${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (sha(bytes) !== hash) throw new Error('editor-download-hash-mismatch');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  // The REH has no licence file of its own at its top; its node_modules carry theirs inside the archive.
  await mkdir(path.join(build, 'licenses'), { recursive: true });
  await writeFile(path.join(build, 'licenses', 'editor-server-NOTICE.md'), '# Dev Focus editor server\n\nresources/editor/reh.tar.gz is VSCodium\'s remote '
    + 'extension host, unchanged, from ' + url + ' (SHA-256 ' + hash + '). VSCodium and Code - OSS are released under the MIT '
    + 'licence: https://github.com/VSCodium/vscodium/blob/master/LICENSE and https://github.com/microsoft/vscode/blob/main/LICENSE.txt. '
    + 'The licences of the packages it includes are inside the archive, beside each package.\n');
}
