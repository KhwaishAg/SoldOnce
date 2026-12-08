import { ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';

const API = path.resolve(__dirname, '../..');

export interface ApiProcess {
  url: string;
  /** Resolves when the process ends, with its exit code and signal. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  kill: () => void;
}

export async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

/**
 * Runs the real API as its own operating-system process, so a crash point can SIGKILL it
 * like `kill -9` would. Resolves once /health answers.
 */
export async function startApiProcess(env: Record<string, string>): Promise<ApiProcess> {
  const port = await freePort();
  const child: ChildProcess = spawn(
    process.execPath,
    [path.join(API, 'node_modules/ts-node/dist/bin.js'), '--transpile-only', 'src/main.ts'],
    { cwd: API, env: { ...process.env, ...env, PORT: String(port) }, stdio: 'ignore' },
  );
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal })),
  );
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) throw new Error(`API process exited early with ${child.exitCode}`);
    try {
      if ((await fetch(`${url}/health`)).ok)
        return { url, exited, kill: () => child.kill('SIGKILL') };
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  child.kill('SIGKILL');
  throw new Error('API process did not start');
}
