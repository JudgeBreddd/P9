// Each error a Setup step, a restart or a repair can get back, as [cause, fix]. Its own module so /next shares the words
// without the old Settings code.
export const WIZ_ERR = {
  'daemon-unavailable': ["P9's background service is not answering.", 'It restarts on its own. Retry in a few seconds.'],
  'daemon-outdated': ["P9's background service is older than this app, so it does not have this step.", 'Update P9 where its background service runs (or restart that service after an update), then try again.'],
  'workspace-change-unsupported': ["On this system the folder can't be changed from here.", 'P9 changes it on Linux and Windows.'],
  'workspace-refused': ["That folder can't be the workspace.", "Pick a folder of your own: not your home folder itself, a drive's root or P9's own state folder."],
  'service-missing': ["P9's background service is not installed.", "Run P9's installer again (the README's Install section), then Retry."],
  'dev-task-missing': ["This window runs on a second (dev) P9 that has no Windows task of its own yet, so P9 left the daily one alone.", 'Set up its task with install-windows.ps1 -Unit (for example -Unit p9-dev), then Retry.'],
  'stop-all-failed': ['Something running would not stop, so the folder stayed the same.', 'Stop it in Chat or the terminal dock, then Change the folder again.'],
  'workspace-not-started': ['P9 could not start in that folder, so it went back to the one it was on.', 'Pick another folder.'],
  'workspace-unwritable': ['P9 cannot write to this folder.', 'Change the folder, or give your user write access to this one, then Retry.'],
  'terminal-start-failed': ['The terminal did not open.', 'Retry, or open a terminal of your own and run the command shown.'],
  'terminal-unavailable': ['The terminal did not open.', 'Retry, or open a terminal of your own and run the command shown.'],
  'stop-all-running': ['Stop all is still running.', 'Retry when it is done.'],
  updating: ['P9 is updating and restarts in a moment.', 'Send again in a minute.'],
  'tmux-not-found': ['tmux is not installed.', 'P9 does not know this system\'s package manager, so someone who administers it must install tmux, then Retry. The rest of P9 works without it.'],
  'agents-not-installed': ['P9 could not put the agent where its terminals find it.', 'Continue without it goes on: chats still work, they use the agent P9 ships.'],
  'nothing-to-install': ['That is installed now.', 'Retry checks again.'],
  'wrong-password': ['That password did not work.', 'Check it and press Install again.'],
  'not-allowed': ['Your account cannot install software on this computer.', 'Someone who administers it must install it, then Retry.'],
  'remote-deps-failed': ['P9 on this remote could not check what it needs.', 'Update P9 there, then Retry.'],
  'remote-not-allowed': ['Your account on this remote cannot install software.', 'Someone who administers it must install it, then Retry.'],
  'admin-failed': ['The install did not finish.', 'Retry. If it stops again, your package manager may be busy or offline.'],
  'password-empty': ['Type your admin password first.', 'It is the one you use to sign in to this computer.'],
  'login-running': ['A sign-in is already running.', 'Finish it in your browser, or Cancel it and sign in again.'],
  'login-not-running': ['That sign-in has ended.', 'Sign in again.'],
  'no-sign-in-page': ['The sign-in has not shown its page yet.', 'Wait a few seconds, then try again.'],
  'request-refused': ['That code has characters a sign-in code never has.', 'Copy the code again from the browser and paste only the code.'],
  'shutting-down': ["P9's background service is restarting.", 'Retry in a few seconds.'],
  'settings-file-unknown': ['P9 does not know where its settings file goes.', 'Restart P9, then Retry.'],
  'settings-changed': ['Something else wrote the settings file just now.', 'Retry reads it again.'],
  'settings-invalid': ['Your settings file has an error.', 'Fix it in a text editor, or delete it, then Retry. P9 never changes a file it cannot read.'],
  'paths-required': ['This folder already has things in it, so P9 needs the paths to use.', 'Check the paths above, then Create again.'],
  'paths-invalid': ['A path is not one P9 can use.', 'Each is inside the workspace, written with / and without .. (for example docs/AGENTS.md).'],
  'settings-exist': ['A settings file appeared meanwhile, so nothing was written.', 'Retry reads it.'],
  'pick-outside': ['That is outside the workspace.', 'Pick a file or folder inside it.'],
  'pick-root': ['That is the workspace folder itself.', 'Pick a file or folder inside it.'],
  'server-mode-local-only': ["That changes this computer's P9, and this window is working on a remote.", 'Switch to Local (the top-bar badge or Settings > Remote Connect), then try again.'],
  'path-is-a-file': ['That path names a file where P9 needs a folder.', 'Pick a folder for it, or move that file out of the way, then Create again.'],
};
// A restart's or repair's answer as the notice both Settings screens show; a Cancel in main's own window has none.
export const serviceNote = (r, repair) => {
  const verb = repair ? 'repair' : 'restart', done = verb + 'ed';
  return !r.cancelled && { kind: r.restarted ? done : 'not ' + done, level: r.restarted ? 'ok' : 'bad', txt: r.restarted ? 'P9 ' + done + '.'
    : WIZ_ERR[r.error]?.join(' ') ?? 'Could not ' + verb + ' P9 (' + r.error + (r.detail ? ': ' + r.detail : '') + ')' };
};
// The setup checks the wizard and its row count (both screens). pick: an agent installed or signed in; off Linux tmux is null and
// counts as done (the dock's terminals are tmux there only).
export function setupDone(s) { return { workspace: s.writable, pick: !!(s.claudeCli || s.codexCli || s.agyCli || s.claude || s.codex || s.agy), agents: !!(s.claude || s.codex || s.agy), mission: (!s.settingsPresent && !s.found?.registry && !s.found?.waiting) || s.settings && s.agentsFile !== false && s.registryFile !== false && !(s.agentsFile === null && s.registryFile === null && (s.found?.registry || s.found?.waiting)), terminal: s.tmux !== false }; }
export const STEP_NAMES = { workspace: 'workspace folder', agents: 'agent sign-in', mission: 'Mission Control files', terminal: 'terminal' };
