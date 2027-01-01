// The remote login page: request enrollment (the user approves it), register a passkey, or log in with one.
// Phase 11 builds the phone UI behind it; this page only gets a device a session.
export const loginPage = '<!doctype html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1"><title>P9 login</title>'
  + '<style>body{font:16px system-ui;margin:0 auto;max-width:28rem;padding:1rem;background:#0b0d12;color:#e8eaf0}'
  + 'button,input{box-sizing:border-box;font:inherit;width:100%;padding:.75rem;margin:.25rem 0;border-radius:.5rem;border:1px solid #39404f;background:#161a22;color:inherit}'
  + 'button{background:#2f5bd3;border:0}#code{font-size:2rem;letter-spacing:.3rem;text-align:center}</style></head><body>'
  + '<h1>P9</h1><button id="login">Log in with passkey</button>'
  + '<h2>New device</h2><input id="name" placeholder="Device name" maxlength="40" autocomplete="off">'
  + '<button id="enroll">Ask to join</button><p id="code"></p><p id="status" role="status"></p>'
  + '<script src="/login.js"></script></body></html>';

export const loginScript = String.raw`
const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const status = (message) => { document.getElementById('status').textContent = message; };
async function post(path, body) {
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
function encode(credential) {
  const r = credential.response;
  const response = { clientDataJSON: text(r.clientDataJSON) };
  if (r.attestationObject) Object.assign(response, { attestationObject: text(r.attestationObject), transports: r.getTransports?.() ?? [] });
  else Object.assign(response, { authenticatorData: text(r.authenticatorData), signature: text(r.signature),
    userHandle: r.userHandle ? text(r.userHandle) : undefined });
  return { id: credential.id, rawId: text(credential.rawId), type: credential.type, response,
    clientExtensionResults: credential.getClientExtensionResults(), authenticatorAttachment: credential.authenticatorAttachment ?? undefined };
}
function done(result) {
  if (result.status >= 300) return status('Refused (' + (result.body.error ?? result.status) + ')');
  sessionStorage.setItem('p9-csrf', result.body.csrf);
  // The phone keeps it as long as the session can last, so a reopened app is still signed in (csrf.mjs).
  localStorage.setItem('p9-csrf', JSON.stringify({ token: result.body.csrf, at: Date.now() }));
  sessionStorage.removeItem('p9-ended');
  status('Logged in.');
  // A "Continue on phone" link that met sign-in keeps its chat; only an exact #chat=<uuid>, so the page bounces nowhere else.
  const chat = /^#chat=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(location.hash) ? location.hash : '';
  location.replace('/next/' + chat);
}
// Clear any cached phone snapshot whenever the login page loads (session expired, revoked, or locked).
try { localStorage.removeItem('p9-phone-cache-v1'); } catch {}
// P2: the phone app sent us here because its session ended; say so, and that nothing typed was lost.
if (sessionStorage.getItem('p9-ended')) status('Your sign-in ended. Log in again: what you typed is kept.');
document.getElementById('login').onclick = async () => {
  const attempt = async (body) => {
    const start = await post('/auth/login/options', body);
    if (start.status !== 200) return { error: 'Refused (' + (start.body.error ?? start.status) + ')' };
    const options = start.body.options;
    const credential = await navigator.credentials.get({ publicKey: { ...options, challenge: bytes(options.challenge),
      allowCredentials: [] } }).catch(() => null);
    return { credential, legacyAvailable: !!start.body.legacyAvailable };
  };
  // A phone set up before the tailnet sign-in has its passkey under this machine's own name. The page asks for the
  // passkey that worked last, and for the other one only on a fresh tap: iOS may refuse a second sheet without one.
  const legacy = localStorage.getItem('p9-passkey-legacy') === '1';
  const run = await attempt(legacy ? { legacy: true } : {});
  if (run.error) return status(run.error);
  if (!run.credential) {
    if (!legacy && !run.legacyAvailable) return status('Cancelled.');
    localStorage.setItem('p9-passkey-legacy', legacy ? '0' : '1');
    return status(legacy ? 'Cancelled. Tap Log in again to use the newer passkey.'
      : 'Cancelled. If this phone was set up before the update, tap Log in again to use its older passkey.');
  }
  const result = await post('/auth/login/verify', encode(run.credential));
  // The older passkey was refused (this phone was enrolled again since): the next tap goes back to the newer one.
  if (legacy && result.status >= 300) {
    localStorage.setItem('p9-passkey-legacy', '0');
    return status('Refused (' + (result.body.error ?? result.status) + '). Tap Log in again to use the newer passkey.');
  }
  done(result);
};
document.getElementById('enroll').onclick = async () => {
  // One request at a time: a second tap used to ask the desktop for a second approval (S1).
  const button = document.getElementById('enroll');
  if (button.disabled) return;
  button.disabled = true;
  try { await enroll(); } finally { button.disabled = false; }
};
async function enroll() {
  // Only this page can finish what it asks for: P9 gets the secret's hash now, and the secret with the next steps.
  const secret = text(crypto.getRandomValues(new Uint8Array(32)));
  const hash = text(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));
  const asked = await post('/auth/enroll', { name: document.getElementById('name').value.trim(), hash });
  if (asked.status !== 201) return status('Refused (' + (asked.body.error ?? asked.status) + ')');
  document.getElementById('code').textContent = asked.body.code;
  status('Approve this code on the computer or on a phone already signed in, then come back here.');
  for (let i = 0; i < 300; i++) {
    const start = await post('/auth/enroll/' + asked.body.enrollment + '/options', { secret }).catch(() => ({})); // no answer, like a phone just awake: asked again
    if (start.status === 200) {
      const options = start.body.options;
      const credential = await navigator.credentials.create({ publicKey: { ...options, challenge: bytes(options.challenge),
        user: { ...options.user, id: bytes(options.user.id) }, excludeCredentials: [] } }).catch(() => null);
      if (!credential) return status('Cancelled. Ask to join again.');
      const result = await post('/auth/enroll/' + asked.body.enrollment + '/verify', { ...encode(credential), secret });
      // A passkey made now is under the current name, so a login asks for it first again.
      if (result.status < 300) localStorage.removeItem('p9-passkey-legacy');
      return done(result);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  status('Approval timed out.');
}
`;
