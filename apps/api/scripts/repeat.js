// Runs the same jest command several times and stops at the first failure.
// Usage: node scripts/repeat.js <times> <jest path patterns...>
const { spawnSync } = require('node:child_process');

const times = Number(process.argv[2] ?? 20);
const patterns = process.argv.slice(3);
let passed = 0;
for (let run = 1; run <= times; run++) {
  const started = Date.now();
  const res = spawnSync('npx', ['jest', '--runInBand', ...patterns], {
    shell: true,
    encoding: 'utf8',
  });
  const summary = (res.stderr.match(/^Tests:.*$/m) ?? ['(no summary)'])[0];
  console.log(
    `run ${run}/${times}: ${res.status === 0 ? 'PASS' : 'FAIL'} in ${Math.round((Date.now() - started) / 1000)}s  ${summary}`,
  );
  if (res.status !== 0) {
    console.log(res.stderr.slice(-4000));
    process.exit(1);
  }
  passed++;
}
console.log(`all ${passed} runs passed`);
