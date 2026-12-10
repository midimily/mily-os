import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

/** Separate native process groups make either service independently killable in the P0 lab. */
export class Processes {
  children = [];
  interrupted = false;
  #interrupt = () => {
    this.interrupted = true;
    for (const entry of this.children) this.#kill(entry, 'SIGKILL');
  };
  constructor() {
    process.on('SIGTERM', this.#interrupt); process.on('SIGINT', this.#interrupt);
  }
  #kill(entry, signal) {
    if (entry.child.pid && entry.child.exitCode === null && entry.child.signalCode === null) {
      try { process.kill(-entry.child.pid, signal); } catch {}
    }
  }
  async start(name, command, args, workerd = false) {
    if (this.interrupted) throw new Error('Interrupted');
    const child = spawn(command, args, { cwd: process.cwd(), env: process.env, detached: true,
      stdio: ['ignore', 'pipe', 'pipe', ...(workerd ? ['pipe'] : [])] });
    const entry = { name, child, log: '', origin: undefined, origins: {} };
    this.children.push(entry);
    child.stdout.on('data', data => { entry.log += data; });
    child.stderr.on('data', data => { entry.log += data; });
    child.on('error', () => { entry.error = true; });
    let buffer = '';
    (workerd ? child.stdio[3] : child.stdout).on('data', data => {
      buffer += data;
      while (buffer.includes('\n')) {
        const index = buffer.indexOf('\n');
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        try {
          const value = JSON.parse(line);
          if (value.event === 'listen' && Number.isInteger(value.port) && value.port > 0 && value.port <= 65535) {
            entry.origins[value.socket ?? 'http'] = `http://127.0.0.1:${value.port}`;
            if (!workerd || value.socket === 'http') entry.origin = entry.origins[value.socket ?? 'http'];
          }
        } catch { entry.error = true; }
      }
    });
    for (let n = 0; n < 100; n++) {
      if (entry.error || this.interrupted || child.exitCode !== null || child.signalCode !== null) throw new Error(`${name} startup failed`);
      if (entry.origin) return entry;
      await delay(100);
    }
    throw new Error(`${name} startup timeout`);
  }
  async stop(entry, signal = 'SIGTERM') {
    if (!entry || entry.child.exitCode !== null || entry.child.signalCode !== null) return;
    const closed = once(entry.child, 'close');
    this.#kill(entry, signal);
    const timer = setTimeout(() => this.#kill(entry, 'SIGKILL'), 3000);
    try { await closed; } finally { clearTimeout(timer); }
  }
  async close() {
    await Promise.all(this.children.map(entry => this.stop(entry)));
    process.off('SIGTERM', this.#interrupt); process.off('SIGINT', this.#interrupt);
  }
}
