// Stands in for a test runner that writes a P9_PASS line to stderr while a test's long line (a picture) is half written.
process.stdout.write('P9_SHOT picture ' + 'a'.repeat(1000));
setTimeout(() => process.stderr.write('P9_PASS test/a.test.mjs:1:1 :: passes meanwhile\nP9_RUN_DONE\n'), 100);
setTimeout(() => process.stdout.write('b'.repeat(1000) + '\nlast words, no line end'), 200);
