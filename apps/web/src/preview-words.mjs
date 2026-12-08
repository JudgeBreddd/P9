// The Preview panel's refusal words, by the desktop's answer (preview-ipc.mjs): the old screen's panel (preview-panel.mjs)
// and /next's (next/preview.tsx) both say these.
export const PREVIEW_WHY = {
  'preview-port-refused': 'The server only opens a saved macro\'s preview address. Save the macro\'s preview URL, then Reload.',
  'server-old': 'The P9 on the remote is older than the preview. Update P9 there, then Reload.',
  'daemon-unavailable': 'The remote P9 is not answering. Reload once it is back.',
  'preview-url-refused': 'The preview opens only http or https pages on localhost, 127.0.0.1 or [::1].',
  'preview-remote-os': 'The preview of a remote P9 works on Linux only for now. A macro on this computer still opens here.',
};
