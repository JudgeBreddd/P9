// The live-chat transport: one daemon chat call with its operation ID (the idempotency key) and retry rules.
// Pure: no page, no toasts. /next uses it directly.
// chat(action, body) is window.p9.chat; sendCap is how long a prompt keeps asking under its one ID.
export async function liveCall(chat, action, payload = {}, sendCap = 600000) {
  const body = ['list', 'events', 'lock'].includes(action) ? payload : { op: crypto.randomUUID(), ...payload }, start = Date.now();
  // outcome-unknown is the daemon still running the first try of this ID. The same ID again gets that try's own
  // answer once it ends (a prompt answers when its turn starts), never a second copy. Once unsure, a dropped connection (503)
  // keeps it unsure and asks again too: the first try may still land. One deadline from the first try, for every try,
  // checked again after each pause; then unsure. A prompt keeps asking under its one ID for up to 10 minutes
  // (sendCap), showing Sending… while a later send waits behind it in its chat's line, so an answer that comes late is
  // still its own and nothing is sent twice. The cap is for an ID the daemon never finishes: a daemon restarted mid-send
  // answers outcome-unknown for it for good (ledger.mjs). A git action (gitAct) waits as long: a commit hook or a push
  // can take minutes. A review (githubReview) and Continue (githubManage) end with a prompt, and an issue (githubIssue), a comment (githubComments) or a Run again (githubChecks) is several GitHub calls. Run now (runSchedule) starts an agent. ponytail: 60 s for every other action.
  const end = start + (['prompt', 'gitAct', 'githubReview', 'githubManage', 'githubIssue', 'githubComments', 'githubChecks', 'runSchedule'].includes(action) ? sendCap : 60000), unknown = { status: 409, body: { error: 'outcome-unknown', operation: body.op } };
  // One deadline for the whole call, cleared once it settles, never one timer per try.
  let timer; const cap = body.op && new Promise(res => { timer = setTimeout(() => res(unknown), end - start); });
  const ask = () => body.op ? Promise.race([chat(action, body), cap]) : chat(action, body);
  const pause = () => new Promise(res => setTimeout(res, 1000));
  let r;
  try {
    r = await ask();
    // A first try that may have gone out (unsure) stays unsure whatever the next try meets, so it is read here,
    // before any retry: a plain 503 after it must not send it back to the box, since the daemon may have taken it.
    let unsure = r.status === 503 && !!r.body?.unsure;
    // ponytail: one retry with the same operation ID after an unanswered request; the daemon replays it or says outcome-unknown.
    if (r.status === 503 && body.op && !unsure) { await pause(); if (Date.now() < end) r = await ask(); }
    // A link that dropped after the request went out (main says unsure: teh.mjs failedReply) is unsure too, even
    // before any outcome-unknown: the daemon may have taken it, so it keeps asking under its ID rather than coming back to be
    // sent again. One that never went out (nothing listening) is not, and comes back at once.
    while (body.op) {
      if ((r.status === 409 && r.body?.error === 'outcome-unknown') || (r.status === 503 && r.body?.unsure)) unsure = true; else if (!(unsure && r.status === 503)) break;
      if (end - Date.now() <= 1000) { r = unknown; break; }
      await pause();
      if (Date.now() >= end) { r = unknown; break; } // a pause that woke late (a suspended timer) asks nothing more
      r = await ask();
    }
  } finally { clearTimeout(timer); }
  return { r, body, start };
}
