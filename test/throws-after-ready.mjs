// A real daemon that throws once it is up (events-service.test.mjs): the black box must keep the crash and its stack.
await import('../apps/server/main.mjs');
setTimeout(() => { throw new Error('p9-test-uncaught'); }, 1500);
