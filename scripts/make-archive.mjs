// Builds KhwaishAgarwala_P1.zip for submission: a clean clone of this repository, so it holds the
// tracked files and the full git history, and never node_modules, .env, build output or Docker
// volumes. Usage: npm run archive
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const NAME = 'KhwaishAgarwala_P1';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const run = (cmd, cwd = root) => execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const dirty = run('git status --porcelain');
if (dirty) {
  console.error('Commit or stash these changes first; the archive is built from commits only:\n' + dirty);
  process.exit(1);
}

const work = mkdtempSync(path.join(tmpdir(), 'soldonce-archive-'));
const copy = path.join(work, NAME);
run(`git clone --quiet --no-hardlinks "${root}" "${copy}"`);
try {
  run(`git remote set-url origin "${run('git remote get-url origin')}"`, copy);
} catch {
  // no remote configured: leave the clone as it is
}

const zip = path.join(root, `${NAME}.zip`);
if (existsSync(zip)) rmSync(zip);
try {
  run(`zip -qr "${zip}" ${NAME}`, work);
} catch {
  // Windows ships bsdtar, which writes zip files. Name it fully: GNU tar from Git Bash cannot.
  const tar = process.platform === 'win32' ? `"${path.join(process.env.SystemRoot ?? 'C:\Windows', 'System32', 'tar.exe')}"` : 'tar';
  run(`${tar} -a -c -f "${zip}" ${NAME}`, work);
}
rmSync(work, { recursive: true, force: true });

const files = Number(run('git ls-files | wc -l'));
console.log(`${zip}\n${(statSync(zip).size / 1024 / 1024).toFixed(1)} MB, ${files} tracked files plus .git, HEAD ${run('git rev-parse --short HEAD')}`);
