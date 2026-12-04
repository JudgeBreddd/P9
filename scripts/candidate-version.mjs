import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };

// A version CI gives one build only, with no commit (windows-installer.yaml, Run workflow with a version, or the nightly).
// A candidate, <package.json version>-rc.<n>: installed, it is offered the release it leads to (0.1.5 is newer than
// 0.1.5-rc.1) and never another candidate, since candidates attach to no release. A nightly, <x.y.z>-beta.<n> of
// package.json's x.y.z: built only for its own tag v<version>, whose draft release it attaches to. Anything else is refused.
export function candidateVersion(base, wanted, tag = '') {
  const core = base.replace(/-.*$/, '');
  const numbered = prefix => wanted.startsWith(prefix) && /^[1-9]\d{0,3}$/.test(wanted.slice(prefix.length));
  if (/^\d+\.\d+\.\d+$/.test(base) && numbered(base + '-rc.')) {
    if (tag) throw new Error('candidate-attaches-nothing: leave the tag empty');
    return wanted;
  }
  if (/^\d+\.\d+\.\d+$/.test(core) && numbered(core + '-beta.')) {
    if (tag !== 'v' + wanted) throw new Error(`nightly-needs-its-tag: v${wanted}`);
    return wanted;
  }
  throw new Error(`not-a-candidate: use ${base}-rc.<n>, or ${core}-beta.<n> with its tag`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(candidateVersion(pkg.version, process.argv[2] ?? '', process.argv[3] ?? ''));
}
