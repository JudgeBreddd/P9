import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { remoteDaemon } from './helpers.mjs';
import { phoneNext } from './phone-c16-helpers.mjs';

// O146: scripts/shot.mjs only looks. Every request it lets out is a GET or a HEAD, a WebSocket connects but none of the page's
// frames reach the server (the server's frames reach the page), a terminal socket never reaches the server at all, and the
// session token is never printed or written. It runs against a real daemon, signed in, through a proxy that records every
// method it sees; a probe page served by the proxy tries every way a page can send something.
const script = fileURLToPath(new URL('../scripts/shot.mjs', import.meta.url));
const PROBE = `<!doctype html><title>probe</title><body><h1>probe</h1><form id=f method=post action=/chat/x/prompt><input name=a value=1></form><script>
for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) fetch('/chat/x/prompt', { method, body: '{}' }).catch(() => {});
navigator.sendBeacon('/chat/x/prompt', 'beacon');
const xhr = new XMLHttpRequest(); xhr.open('POST', '/chat/x/prompt'); xhr.send('xhr');
const ws = new WebSocket(location.origin.replace('http', 'ws') + '/probe-socket');
ws.onopen = () => ws.send('from-page-on-open');
ws.onmessage = (event) => { ws.send('from-page-reply'); fetch('/got/' + event.data); };
new WebSocket(location.origin.replace('http', 'ws') + '/terminals/x/socket');
setTimeout(() => document.getElementById('f').submit(), 200);
</script>`;

function run(args, env) {
  return new Promise((resolve) => execFile(process.execPath, [script, ...args], { env: { ...process.env, ...env }, timeout: 90000 },
    (error, stdout, stderr) => resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr })));
}

test('O146: the screenshot script sends only GET and HEAD and never shows the token', { timeout: 240000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  const { session } = await phoneNext(t, server);
  assert.ok(session.token && session.token.length > 8, 'no session token to sign in with');

  // The proxy: every method and upgrade it sees is kept; /probe is its own page, the rest goes to the daemon with the daemon's own
  // host and origin (the daemon refuses another origin, and the proxy's port is another origin).
  const seen = [], upgrades = [], answered = [];
  const proxy = http.createServer((request, response) => {
    seen.push(request.method + ' ' + request.url.split('?')[0]);
    if (request.url === '/probe') { response.writeHead(200, { 'content-type': 'text/html' }); return response.end(PROBE); }
    const forward = http.request({ host: '127.0.0.1', port: server.port, method: request.method, path: request.url, headers: { ...request.headers, host: server.host, ...(request.headers.origin ? { origin: server.origin } : {}), ...(request.headers.referer ? { referer: server.origin + new URL(request.headers.referer).pathname } : {}) } },
      (answer) => { answered.push(answer.statusCode + ' ' + request.method + ' ' + request.url.split('?')[0]); response.writeHead(answer.statusCode, answer.headers); answer.pipe(response); });
    forward.on('error', () => response.destroy());
    request.pipe(forward);
  });
  // Every upgrade lands on a counting socket server: it sends the probe one frame of live data and counts each frame it gets.
  const sockets = new WebSocketServer({ noServer: true });
  let framesFromPage = 0;
  proxy.on('upgrade', (request, socket, head) => {
    upgrades.push(request.url);
    sockets.handleUpgrade(request, socket, head, (ws) => {
      ws.on('message', () => { framesFromPage += 1; });
      if (request.url === '/probe-socket') ws.send('live');
    });
  });
  t.after(() => { for (const ws of sockets.clients) ws.terminate(); sockets.close(); });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { proxy.closeAllConnections(); proxy.close(resolve); }));
  const out = await mkdtemp(path.join(os.tmpdir(), 'p9-shot-'));
  const env = { P9_SHOT_BASE: 'http://app.p9.localhost:' + proxy.address().port, P9_SHOT_TOKEN: session.token, P9_SHOT_CSRF: session.csrf, P9_SHOT_OUT: out, P9_SHOT_WAIT: '1500' };

  const probe = await run(['/probe', 'desktop'], env);
  assert.equal(probe.code, 0, 'the probe shot failed: ' + probe.stderr);
  const phoneShot = await run(['/next/', 'phone'], env);
  assert.equal(phoneShot.code, 0, 'the phone shot failed: ' + phoneShot.stderr);
  const list = path.join(out, 'list.json');
  await writeFile(list, JSON.stringify([{ row: 'O146', claim: 'the chat list draws', path: '/next/', size: 'phone' }, { row: 'O146', claim: '/next at desktop size (/ redirects to /next/)', path: '/', size: 'desktop' }]));
  const many = await run(['--list', list], env);
  assert.equal(many.code, 0, 'the list run failed: ' + many.stderr);

  // Only looked: nothing but GET and HEAD reached the server, the socket connected and carried the server's frame to the page
  // (the probe then asked for /got/live), no frame from the page reached the server, and the probe's attempts were stopped.
  const changing = seen.filter((line) => !/^(GET|HEAD) /.test(line));
  assert.deepEqual(changing, [], 'a request that is not GET or HEAD reached the server');
  assert.ok(upgrades.includes('/probe-socket'), 'the probe page\'s WebSocket never connected');
  assert.ok(!upgrades.some((url) => url.startsWith('/terminals/')), 'a terminal socket reached the server: ' + JSON.stringify(upgrades));
  assert.ok(seen.includes('GET /got/live'), 'the server\'s frame never reached the page');
  assert.equal(framesFromPage, 0, 'a WebSocket frame from the page reached the server');
  assert.ok(Number(probe.stderr.match(/dropped (\d+) WebSocket frame/)?.[1] ?? 0) >= 2, 'the script did not drop the probe page\'s two frames: ' + probe.stderr);
  assert.match(probe.stderr, /stopped \d+ request/, 'the probe page sent nothing for the script to stop');
  assert.ok(seen.includes('GET /next/'), 'the phone page (/next) was never asked for');
  // Signed in: the phone page's own chat list call was answered, not refused.
  assert.ok(answered.includes('200 GET /chat'), 'the phone was not signed in: ' + answered.join(', '));

  // It made what it says, where it says: PNGs in one dated folder, and one page with every shot and its claim.
  const day = path.join(out, new Date().toISOString().slice(0, 10));
  for (const result of [probe, phoneShot]) {
    const file = result.stdout.trim();
    assert.equal(path.dirname(file), day, 'the PNG is not in the dated folder');
    assert.deepEqual([...(await readFile(file)).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'not a PNG');
  }
  const page = await readFile(many.stdout.trim(), 'utf8');
  assert.match(page, /the chat list draws/); assert.match(page, /\/next at desktop size/);
  assert.equal((page.match(/<img /g) ?? []).length, 2, 'the page does not show both shots');

  // The token is never printed and never written to the output folder.
  for (const result of [probe, phoneShot, many]) for (const secret of [session.token, session.csrf]) assert.ok(!(result.stdout + result.stderr).includes(secret), 'the sign-in was printed');
  for (const name of await readdir(day)) for (const secret of [session.token, session.csrf]) assert.ok(!(await readFile(path.join(day, name))).includes(secret), 'the sign-in was written to ' + name);
  console.log('PASS O146: GET/HEAD only, socket live with 0 page frames out, terminal socket never upgraded, token never shown; ' + JSON.stringify({ upgrades, framesFromPage, requests: seen.length, answered: answered.length, stopped: probe.stderr.trim(), files: (await readdir(day)).length }));
});
