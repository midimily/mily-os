// Synthetic P0 fixtures only. This is not the Workshop kernel or a production API.
import { DurableObject, restore } from 'cloudflare:workers';

const facetCode = `
import { DurableObject } from 'cloudflare:workers';
export class Counter extends DurableObject {
  increment() {
    const n = (this.ctx.storage.kv.get('count') ?? 0) + 1;
    this.ctx.storage.kv.put('count', n);
    return n;
  }
  read() { return this.ctx.storage.kv.get('count') ?? 0; }
}`;

const queryCode = `
import { WorkerEntrypoint } from 'cloudflare:workers';
export default class extends WorkerEntrypoint {
  async query() {
    const attempts = [];
    for (const url of ['http://127.0.0.1:8787/ping', 'http://169.254.169.254/', 'https://example.com/']) {
      try { await fetch(url); attempts.push({url, denied: false}); }
      catch (error) { attempts.push({url, denied: true, reason: error.message}); }
    }
    return { answer: 42, bindings: Object.keys(this.env), attempts };
  }
}`;

export class Probe extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS samples (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
  }

  [restore](params) {
    if (params?.kind !== 'counter') throw new Error('Unknown persistent capability');
    const worker = this.env.LOADER.get('p0-counter-v1', () => ({
      compatibilityDate: '2026-02-01',
      compatibilityFlags: ['allow_irrevocable_stub_storage'],
      mainModule: 'facet.js', modules: { 'facet.js': facetCode }, env: {}, globalOutbound: null,
    }));
    return this.ctx.facets.get('counter', () => ({ class: worker.getDurableObjectClass('Counter'), id: 'counter' }));
  }

  async seed() {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.kv.put('value', 'committed');
      this.ctx.storage.sql.exec('INSERT OR REPLACE INTO samples VALUES (?, ?)', 1, 'committed');
    });
    let rolledBack = false;
    try {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.kv.put('value', 'must-rollback');
        this.ctx.storage.sql.exec('UPDATE samples SET value = ?', 'must-rollback');
        throw new Error('intentional rollback');
      });
    } catch (error) { if (error.message !== 'intentional rollback') throw error; rolledBack = true; }
    const stub = await this.ctx.restore({kind: 'counter'});
    await stub.increment();
    this.ctx.storage.kv.put('capability', stub);
    return { rolledBack, ...await this.read() };
  }

  async read() {
    const stub = this.ctx.storage.kv.get('capability');
    return {
      value: this.ctx.storage.kv.get('value') ?? null,
      rows: this.ctx.storage.sql.exec('SELECT id, value FROM samples ORDER BY id').toArray(),
      facetCount: stub ? await stub.read() : null,
      alarms: this.ctx.storage.kv.get('alarms') ?? 0,
    };
  }

  async schedule() {
    await this.ctx.storage.setAlarm(Date.now() + 3000);
    return {scheduled: true};
  }

  alarm() {
    // Local transactional effect; this does not prove external delivery exactly-once.
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.kv.put('alarms', (this.ctx.storage.kv.get('alarms') ?? 0) + 1);
    });
  }
}

export default {
  async fetch(request, env) {
    if (request.headers.get('X-P0-Run') !== '__P0_RUN_TOKEN__') return new Response('Not found', {status: 404});
    const path = new URL(request.url).pathname;
    if (path === '/ping') return Response.json({ready: true});
    const stub = env.STATE.getByName('synthetic-workspace');
    if (request.method === 'POST' && path === '/seed') return Response.json(await stub.seed());
    if (request.method === 'POST' && path === '/schedule') return Response.json(await stub.schedule());
    if (request.method === 'GET' && path === '/read') return Response.json(await stub.read());
    if (request.method === 'GET' && path === '/dynamic') {
      const worker = env.LOADER.get('p0-query-v1', () => ({
        compatibilityDate: '2026-02-01', mainModule: 'query.js', modules: {'query.js': queryCode},
        env: {}, globalOutbound: null,
      }));
      return Response.json(await worker.getEntrypoint().query());
    }
    return new Response('Not found', {status: 404});
  },
};
