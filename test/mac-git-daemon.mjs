// The daemon as on a Mac whose git and xcode-select are the test's stand-ins (mac-git.test.mjs).
import { mac } from '../apps/server/git-program.mjs';
Object.assign(mac, JSON.parse(process.env.MAC_GIT_TEST));
await import('../apps/server/main.mjs');
