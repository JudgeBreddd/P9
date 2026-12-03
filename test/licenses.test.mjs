import { test } from 'node:test';
import assert from 'node:assert/strict';
import { licenseAllowed } from '../scripts/licenses.mjs';

// Dependency PRs merge on green CI (2026-12-03): the licence check passes any version bump and stops only a licence that
// is not on the allowed list, or a package that states none.
test('licence rules: listed licences and SPDX OR/AND expressions; unlisted, missing and stray custom terms fail', () => {
  assert.equal(licenseAllowed('x', 'MIT'), true);
  assert.equal(licenseAllowed('x', '(MPL-2.0 OR Apache-2.0)'), true);
  assert.equal(licenseAllowed('x', '(GPL-3.0 OR MIT)'), true);
  assert.equal(licenseAllowed('x', 'GPL-3.0'), false);
  assert.equal(licenseAllowed('x', '(MIT AND GPL-3.0)'), false);
  assert.equal(licenseAllowed('x', '(MIT OR GPL-3.0) AND Apache-2.0'), true);
  assert.equal(licenseAllowed('x', 'MIT AND (GPL-3.0 OR AGPL-3.0)'), false);
  assert.equal(licenseAllowed('x', 'GPL-3.0 OR MIT AND Apache-2.0'), true);
  assert.equal(licenseAllowed('x', '(MIT'), false);
  assert.equal(licenseAllowed('x', undefined), false);
  assert.equal(licenseAllowed('x', ''), false);
  assert.equal(licenseAllowed('@anthropic-ai/claude-agent-sdk', 'SEE LICENSE IN README.md'), true);
  assert.equal(licenseAllowed('@anthropic-ai/claude-agent-sdk-darwin-arm64', 'SEE LICENSE IN LICENSE.md'), true);
  assert.equal(licenseAllowed('other', 'SEE LICENSE IN LICENSE.md'), false);
});
