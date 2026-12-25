// A restart's or repair's answer as the notice the bell and Settings show; a Cancel in main's own window has none.
// words: wiz-err.mjs's WIZ_ERR, passed in so /next's startup JS does not carry it; without it the error's own code is said.
export const serviceNote = (r, repair, words) => {
  const verb = repair ? 'repair' : 'restart', done = verb + 'ed';
  return !r.cancelled && { kind: r.restarted ? done : 'not ' + done, level: r.restarted ? 'ok' : 'bad', txt: r.restarted ? 'P9 ' + done + '.'
    : words?.[r.error]?.join(' ') ?? 'Could not ' + verb + ' P9 (' + r.error + (r.detail ? ': ' + r.detail : '') + ')' };
};
