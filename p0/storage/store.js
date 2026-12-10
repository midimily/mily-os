import { DurableObject } from 'cloudflare:workers';
import { key, MAX_BYTES, options } from './core.js';

// One object per deployment binding, chosen by server configuration, never a client scope field.
export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS objects (key TEXT PRIMARY KEY, body BLOB NOT NULL, meta TEXT NOT NULL, expires INTEGER)');
  }
  put(name, body, meta, expires) {
    key(name);
    if (!(body instanceof ArrayBuffer) || body.byteLength > MAX_BYTES || typeof meta !== 'string' || new TextEncoder().encode(meta).length > 16384) throw new TypeError('Invalid stored value');
    JSON.parse(meta);
    if (expires !== null && (!Number.isSafeInteger(expires) || expires <= 0)) throw new TypeError('Invalid expiration');
    this.ctx.storage.sql.exec('INSERT INTO objects VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET body=excluded.body,meta=excluded.meta,expires=excluded.expires',name,body,meta,expires);
  }
  get(name, body = true) {
    key(name);
    const rows = this.ctx.storage.sql.exec(`SELECT key, ${body ? 'body,' : ''} length(body) AS size, meta, expires FROM objects WHERE key = ? AND (expires IS NULL OR expires > ?)`,name,Date.now()).toArray();
    return rows[0] ?? null;
  }
  remove(names) {
    if (!Array.isArray(names) || names.length > 1000) throw new TypeError('Invalid delete batch');
    names.forEach(name => key(name));
    this.ctx.storage.transactionSync(() => {
      for (const name of names) this.ctx.storage.sql.exec('DELETE FROM objects WHERE key = ?',name);
    });
  }
  list(query) {
    options(query,['prefix','limit','after']);
    if (typeof query.prefix !== 'string' || typeof query.after !== 'string' || !Number.isInteger(query.limit) || query.limit < 1 || query.limit > 1000) throw new TypeError('Invalid list query');
    return this.ctx.storage.sql.exec('SELECT key, length(body) AS size, meta, expires FROM objects WHERE substr(key,1,length(?)) = ? AND key > ? AND (expires IS NULL OR expires > ?) ORDER BY key COLLATE BINARY LIMIT ?',query.prefix,query.prefix,query.after,Date.now(),query.limit+1).toArray();
  }
}
export default { fetch() { return new Response('Not exposed', {status:404}); } };
