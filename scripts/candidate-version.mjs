import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };

// The version a CI build packages (windows-installer.yaml). With no version, the source's own, and a tag must name it:
// a tag whose source says another version (a nightly's tag rebuilt by hand) would replace its feeds with the wrong one.
// A candidate, <package.json version>-rc.<n> with no tag: installed, it is offered the release it leads to (0.1.5 is
// newer than 0.1.5-rc.1) and never another candidate, since candidates attach to no release. A nightly,
// <x.y.z>-beta.<n> of package.json's x.y.z: only from the nightly workflow (it passes its update list) and only for its
// own tag v<version>, whose draft release it attaches to. Anything else is refused.

// The one bound on <n>, for the nightly's allocator as well as here.
export const SUFFIX = '[1-9]\\d{0,3}';
export const MAX_N = 9999;

export function candidateVersion(base, wanted, tag = '', nightly = false) {
  const core = base.replace(/-.*$/, '');
  const numbered = prefix => wanted.startsWith(prefix) && new RegExp(`^${SUFFIX}$`).test(wanted.slice(prefix.length));
  if (/^\d+\.\d+\.\d+$/.test(base) && numbered(base + '-rc.')) {
    if (tag) throw new Error('candidate-attaches-nothing: leave the tag empty');
    return wanted;
  }
  if (nightly && /^\d+\.\d+\.\d+$/.test(core) && numbered(core + '-beta.')) {
    if (tag !== 'v' + wanted) throw new Error(`nightly-needs-its-tag: v${wanted}`);
    return wanted;
  }
  throw new Error(`not-a-candidate: use ${base}-rc.<n> with no tag (a <x.y.z>-beta.<n> comes only from the nightly)`);
}

export function buildVersion(base, wanted, tag = '', nightly = false) {
  if (wanted) return candidateVersion(base, wanted, tag, nightly);
  if (nightly) throw new Error('nightly-needs-its-version');
  if (tag && tag !== 'v' + base) throw new Error(`tag-is-not-this-source: ${tag}'s package.json says ${base}; a nightly is rebuilt only by a new nightly`);
  return base;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // <version or ''> <tag or ''> <the nightly's update list, or ''>
  const [wanted = '', tag = '', notes = ''] = process.argv.slice(2);
  console.log(buildVersion(pkg.version, wanted, tag, notes !== ''));
}
