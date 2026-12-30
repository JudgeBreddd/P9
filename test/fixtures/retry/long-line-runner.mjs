// Stands in for a test runner whose test prints a line longer than a pipe holds (a picture), with a P9_PASS line on stderr
// while the line is half written and another right after it.
process.stdout.write('P9_SHOT picture ' + 'a'.repeat(1000));
setTimeout(() => process.stderr.write('P9_PASS test/a.test.mjs:1:1 :: passes meanwhile\n'), 100);
setTimeout(() => process.stdout.write('b'.repeat(150000) + '\n'), 200);
setTimeout(() => process.stderr.write('P9_PASS test/a.test.mjs:2:1 :: passes after\nP9_RUN_DONE\n'), 400);
setTimeout(() => process.stdout.write('last words, no line end'), 500);
