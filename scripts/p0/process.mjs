import { spawn } from 'node:child_process';
import { createWriteStream, openSync } from 'node:fs';

/** Keep build tooling away from inherited production credentials. */
export const buildEnvironment = (path) => {
  const env = {};
  for (const name of ['HOME','TMPDIR','TEMP','SYSTEMROOT','SHELL','LANG','http_proxy','https_proxy','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','no_proxy']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return { ...env, PATH: path, CI: 'true', DO_NOT_TRACK: '1', WRANGLER_SEND_METRICS: 'false' };
};

/** Persist command output and reap its process group on timeout; never run through a shell. */
export const runRecorded = ({ command, args, cwd, env, log, timeoutMs = 900_000 }) => new Promise(resolve => {
  // Open before spawning: never execute a command whose evidence cannot be recorded.
  const output = createWriteStream(log, { fd: openSync(log, 'wx') });
  const startedAt = new Date().toISOString();
  const child = spawn(command, args, { cwd, env, detached: process.platform !== 'win32', stdio: ['ignore','pipe','pipe'] });
  let timedOut = false;
  let spawnError;
  let interrupted;
  let force;
  const kill = signal => { if (!child.pid) return; try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, signal); } catch {} };
  const interrupt = signal => { interrupted = signal; kill('SIGTERM'); force ??= setTimeout(() => kill('SIGKILL'), 3000); };
  const onInt = () => interrupt('SIGINT');
  const onTerm = () => interrupt('SIGTERM');
  process.on('SIGINT', onInt); process.on('SIGTERM', onTerm);
  const timer = setTimeout(() => { timedOut = true; kill('SIGTERM'); force = setTimeout(() => kill('SIGKILL'), 3000); }, timeoutMs);
  child.stdout.pipe(output, { end: false });
  child.stderr.pipe(output, { end: false });
  child.on('error', error => { spawnError = error.message; });
  output.on('error', error => { spawnError = error.message; interrupt('log-error'); });
  child.on('close', (code, signal) => {
    clearTimeout(timer); clearTimeout(force);
    process.off('SIGINT', onInt); process.off('SIGTERM', onTerm);
    const finish = () => resolve({ command, args, startedAt, endedAt: new Date().toISOString(), code, signal, timedOut, interrupted, ...(spawnError ? { error: spawnError } : {}), passed: code === 0 && !timedOut && !spawnError && !interrupted });
    if (output.destroyed) finish(); else output.end(finish);
  });
});
