// Deliberately bounded P0 API subset. Unsupported options must never be ignored.
// Stay below Durable Object SQLite's row limit, including metadata. Larger objects need a blob store.
export const MAX_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
export function key(value, max = 1024) {
  if (typeof value !== 'string' || !value || !value.isWellFormed() || value.includes('\0') || encoder.encode(value).length > max || value === '.' || value === '..') throw new TypeError('Invalid storage key');
  return value;
}
export function options(value = {}, allowed = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected options object');
  for (const name of Object.keys(value)) if (!allowed.includes(name)) throw new TypeError(`Unsupported P0 option: ${name}`);
  return value;
}
export function json(value) {
  const result = JSON.stringify(value);
  if (typeof result !== 'string' || encoder.encode(result).length > 16384) throw new TypeError('Invalid or oversized metadata');
  return result;
}
export function expiresAt(value, now = Date.now()) {
  if (value.expiration !== undefined && value.expirationTtl !== undefined) throw new TypeError('Specify one expiration');
  const ttl = value.expirationTtl;
  const expiration = value.expiration;
  if (ttl !== undefined && (!Number.isSafeInteger(ttl) || ttl < 60)) throw new TypeError('expirationTtl must be at least 60 seconds');
  if (expiration !== undefined && (!Number.isSafeInteger(expiration) || expiration < Math.floor(now / 1000) + 60)) throw new TypeError('expiration must be at least 60 seconds in the future');
  const result = ttl !== undefined ? now + ttl * 1000 : expiration !== undefined ? expiration * 1000 : null;
  if (result !== null && !Number.isSafeInteger(result)) throw new TypeError('Invalid expiration');
  return result;
}
export async function bytes(value) {
  if (value === null) return new ArrayBuffer(0);
  if (typeof value === 'string') value = encoder.encode(value);
  if (value instanceof Blob) value = value.stream();
  if (value instanceof ReadableStream) {
    const reader = value.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const {value: chunk, done} = await reader.read();
        if (done) break;
        if (!(chunk instanceof Uint8Array)) throw new TypeError('Expected byte stream');
        total += chunk.byteLength;
        if (total > MAX_BYTES) throw new RangeError('P0 object exceeds 1 MiB');
        chunks.push(chunk.slice());
      }
    } catch (error) { await reader.cancel().catch(() => {}); throw error; }
    finally { reader.releaseLock(); }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
    return result.buffer;
  }
  const view = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : value instanceof ArrayBuffer ? new Uint8Array(value) : null;
  if (!view) throw new TypeError('Expected text, bytes or readable stream');
  if (view.byteLength > MAX_BYTES) throw new RangeError('P0 object exceeds 1 MiB');
  return view.slice().buffer;
}
export function page(value, scope, kind) {
  options(value, ['prefix','limit','cursor']);
  const prefix = value.prefix === undefined ? '' : value.prefix;
  const limit = value.limit === undefined ? 1000 : value.limit;
  if (typeof prefix !== 'string' || !prefix.isWellFormed() || prefix.includes('\0') || encoder.encode(prefix).length > 1024) throw new TypeError('Invalid prefix');
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new TypeError('Invalid list limit');
  let after = '';
  if (value.cursor !== undefined && value.cursor !== '') {
    if (typeof value.cursor !== 'string' || value.cursor.length > 12000) throw new TypeError('Invalid cursor');
    let decoded;
    try { decoded = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(value.cursor), c => c.charCodeAt(0)))); }
    catch { throw new TypeError('Invalid cursor'); }
    if (decoded.v !== 1 || decoded.scope !== scope || decoded.kind !== kind || decoded.prefix !== prefix || typeof decoded.after !== 'string' || !decoded.after.startsWith(prefix)) throw new TypeError('Cursor scope mismatch');
    after = key(decoded.after);
  }
  return {prefix,limit,after};
}
export function cursor(scope, kind, prefix, after) {
  return btoa(String.fromCharCode(...encoder.encode(JSON.stringify({v:1,scope,kind,prefix,after}))));
}
export const hex = data => [...new Uint8Array(data)].map(n => n.toString(16).padStart(2,'0')).join('');
