#!/usr/bin/env python3
"""Report the net code size change between two commits."""
import argparse
import re
import subprocess

SOURCE = re.compile(r'\.(mjs|cjs|js|ts|mts|cts|tsx|jsx|css|astro|sh|py|ps1|html|vue|svelte|rs|go)$')
TEST = re.compile(r'(^|/)(test|tests|e2e|fixtures?)/|\.(test|spec)\.')
COMMENTS = re.compile(
    r'''("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(?<![:\w])//[^\n]*|/\*.*?\*/|<!--.*?-->''',
    re.S,
)
HASH_COMMENTS = re.compile(r'^\s*#[^\n]*', re.M)
TOKENS = re.compile(r'\w+|[^\w\s]')


def git(repo, *args, **options):
    return subprocess.run(['git', '-C', repo, *args], capture_output=True, check=True, **options).stdout


def count_code(repo, rev):
    totals = {'App': [0, 0], 'Tests': [0, 0]}
    # Keep Git's default path quoting to match the reference counter.
    files = []
    for entry in git(repo, 'ls-tree', '-r', rev).decode().splitlines():
        if ' blob ' in entry and SOURCE.search(entry):
            metadata, path = entry.split('\t')
            files.append((metadata.split()[2], path))

    raw = git(repo, 'cat-file', '--batch', input='\n'.join(blob for blob, _ in files).encode())
    offset = 0
    for _, path in files:
        header_end = raw.index(b'\n', offset)
        size = int(raw[offset:header_end].split()[2])
        content_end = header_end + 1 + size
        content = raw[header_end + 1:content_end].decode('utf8', 'replace')
        offset = content_end + 1

        # ponytail: regex comment stripping can misread a stray quote in JSX text or a regex literal.
        if path.endswith(('.sh', '.py', '.ps1')):
            content = HASH_COMMENTS.sub('', content)
        else:
            content = COMMENTS.sub(lambda match: match.group(1) or ' ', content)
        counts = totals['Tests' if TEST.search(path) else 'App']
        counts[0] += sum(1 for line in content.split('\n') if line.strip())
        counts[1] += len(TOKENS.findall(content))
    return totals


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repo')
    parser.add_argument('base')
    parser.add_argument('result')
    args = parser.parse_args()

    base, result = (git(args.repo, 'rev-parse', '--verify', rev + '^{commit}').decode().strip()
                    for rev in (args.base, args.result))
    before = count_code(args.repo, base)
    after = count_code(args.repo, result)

    print('### PR code size\n')
    print(f'Base `{base[:12]}` → result `{result[:12]}`. Positive deltas add code and negative deltas remove code.\n')
    print('| Code | Measure | Base | Result | Net change |')
    print('| --- | --- | ---: | ---: | ---: |')
    for category in before:
        for measure, old, new in zip(('Lines', 'Tokens'), before[category], after[category]):
            delta = f'{new - old:+,}' if new != old else '0'
            print(f'| {category} | {measure} | {old:,} | {new:,} | {delta} |')


if __name__ == '__main__':
    main()
