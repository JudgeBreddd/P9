import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// BODY_DENY as prflow and the PR ready check read it: the rules file sourced by bash, then grep -E on each line.
const rules = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.github', 'pr-rules.sh');
const deny = spawnSync('bash', ['-c', '. "$1" && printf %s "$BODY_DENY"', 'rules', rules], { encoding: 'utf8' }).stdout ?? '';
// prflow and the PR ready check read the rules with bash and grep, so a machine without them has nothing to check.
const skip = spawnSync('bash', ['--version']).error || spawnSync('grep', ['-V']).error ? 'needs bash and grep on PATH' : false;
const refused = (line) => spawnSync('grep', ['-qE', '--', deny], { input: line + '\n' }).status === 0;

test('BODY_DENY refuses internal discussion and local details in a PR body or commit message', { skip }, () => {
  assert.ok(deny, 'BODY_DENY is empty or the rules file does not source');
  for (const line of [
    'Approved by the owner via Capcom chat 0a1b2c3d (REVIEW.md rule 10): "good to go". Covers O1 and O2.',
    'Relayed via Capcom, with the go-ahead.',
    'The lead passed on the answer to Ask 9f8e7d6c.',
    'See chat 12ab34cd for the thread.',
    'Approved by the owner in the lead chat.',
    'Approved by the owner: "ship it".',
    'Approved by the owner (2026-12-21, REVIEW.md rule 10).',
    'Approved by the owner (REVIEW.md rule 10): "good to go".',
    'Approved by the owner (REVIEW.md rule 10). "good to go"',
    'Approved by the owner (REVIEW.md rule 10, in the lead chat).',
    '**Approved by the owner (REVIEW.md rule 10).** "good to go"',
    '**Approved by the owner (REVIEW.md rule 10).** *"good to go"*',
    'Approved by the owner (REVIEW.md rule 10)... good to go',
    'the owner chose A: say it in the panel',
    'a widget may sit on the board more than once (the owner: "Allow copies").',
    'The owner said to drop it.',
    'Checked in run 2026-12-21-' + '101010.',
    'Seen in /ho' + 'me/someone/p9 and ~/p9.',
    'Weakest part: the retry.',
    'Not done: phone width.',
  ]) assert.ok(refused(line), 'not refused: ' + line);
});

test('BODY_DENY lets a normal PR body through', { skip }, () => {
  for (const line of [
    'A new Capcom chat showed no headset and took the agent\'s title until a reload.',
    'Settings > Chat Focus gets a Capcom row that saves the switch.',
    'agy\'s background updater no longer takes the focus once the owner turns it off.',
    'First launch D4: next-live-2 \'/next: the Settings window has the old six pages\' (the owner\'s name).',
    'whether it gets one is an open question for the owner.',
    'Existing path: the chat search index already holds every saying.',
    'No test: a73f1b0e: a test fixture change only.',
    'An approval the lane\'s own agent asks is refused at once.',
    'Approved by the owner (REVIEW.md rule 10).',
    'Approved by the owner (REVIEW.md rule 10).\r', // a body saved from the web editor has CRLF line ends
    'Approved by the owner (REVIEW.md rule 10). ',
    '**Approved by the owner (REVIEW.md rule 10).**',
    'The action is approved by the user before it runs.',
    'The user answers an Ask from the phone; the chat continues.',
  ]) assert.ok(!refused(line), 'refused: ' + line);
});
