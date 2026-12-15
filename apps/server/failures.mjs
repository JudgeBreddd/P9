// P9's own one-off failures that the daemon otherwise only logs (a chat event not saved, a background worker gone, the
// tools server not started), for every screen to say: the memory guard's health() carries them on /chat/events, and
// /next toasts each one into the bell once. The first report of a key is kept and a repeat changes nothing, so a failure
// on every write is one notice, not a flood.
// ponytail: said once per window per daemon run (a window keeps what it said in memory, as with the memory notices, so a
// reload or a new window says a standing failure again); a failure that stops and starts again in the same run is not
// said a second time. Each one's fix is a restart of P9 (restart: a screen offers its Restart P9 button).
const reported = {};

export function reportFailure(key, txt, level = 'bad') { reported[key] ??= { at: Date.now(), kind: 'P9', level, txt, restart: true }; }

export const failures = () => ({ ...reported });

// For tests, which share one record per process.
export const clearFailures = () => { for (const key in reported) delete reported[key]; };

// The first line of an error, short, for a notice's words.
export const short = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 80);
