import { key, options, json, expiresAt, bytes, page, cursor, hex } from 'mily:storage-core';

function binding(env, kind) {
  if (typeof env.SCOPE !== 'string' || !/^[a-z0-9-]{1,64}$/.test(env.SCOPE) || !env.STORE?.getByName) throw new Error('Missing scoped P0 storage binding');
  const scope = `${kind}:${env.SCOPE}`;
  return {
    scope,
    async call(method, ...args) {
      const stub = env.STORE.getByName(scope);
      try { return await stub[method](...args); } finally { stub[Symbol.dispose]?.(); }
    },
  };
}
function kvRead(value) {
  const parsed = typeof value === 'string' ? {type:value} : options(value ?? {}, ['type']);
  const type = parsed.type === undefined ? 'text' : parsed.type;
  if (!['text','json','arrayBuffer','stream'].includes(type)) throw new TypeError('Unsupported KV read type');
  return type;
}
function decode(data, type) {
  if (!data) return null;
  const response = new Response(data);
  if (type === 'stream') return response.body;
  return response[type === 'arrayBuffer' ? 'arrayBuffer' : type]();
}
export function kv(env) {
  const store = binding(env,'kv');
  return Object.freeze({
    async put(name, value, opts = {}) {
      key(name,512); options(opts,['expiration','expirationTtl','metadata']);
      const expires = expiresAt(opts);
      const meta = json({metadata:opts.metadata ?? null});
      if (value === null) throw new TypeError('KV value cannot be null');
      await store.call('put',name,await bytes(value),meta,expires);
    },
    async get(name, opts) {
      key(name,512); const type = kvRead(opts);
      const row = await store.call('get',name);
      return row ? decode(row.body,type) : null;
    },
    async getWithMetadata(name, opts) {
      key(name,512); const type = kvRead(opts);
      const row = await store.call('get',name);
      return {value:row ? await decode(row.body,type) : null,metadata:row ? JSON.parse(row.meta).metadata : null};
    },
    async delete(name) { key(name,512); await store.call('remove',[name]); },
    async list(opts = {}) {
      const query = page(opts,store.scope,'kv');
      const rows = await store.call('list',query);
      const more = rows.length > query.limit;
      const selected = rows.slice(0,query.limit);
      return {keys:selected.map(row => ({name:row.key,metadata:JSON.parse(row.meta).metadata,...(row.expires === null ? {} : {expiration:Math.floor(row.expires/1000)})})),list_complete:!more,cursor:more ? cursor(store.scope,'kv',query.prefix,selected.at(-1).key) : ''};
    },
  });
}
const httpFields = {contentType:'Content-Type',contentLanguage:'Content-Language',contentDisposition:'Content-Disposition',contentEncoding:'Content-Encoding',cacheControl:'Cache-Control',cacheExpiry:'Expires'};
function httpMetadata(value = {}) {
  if (value instanceof Headers) value = Object.fromEntries(Object.entries(httpFields).filter(([,header]) => value.has(header)).map(([field,header]) => [field,value.get(header)]));
  options(value,Object.keys(httpFields));
  return Object.fromEntries(Object.entries(value).map(([name,item]) => {
    if (name === 'cacheExpiry') { const date = new Date(item); if (!Number.isFinite(date.getTime())) throw new TypeError('Invalid cache expiry'); return [name,date.toISOString()]; }
    if (typeof item !== 'string') throw new TypeError('Invalid HTTP metadata');
    return [name,item];
  }));
}
function r2Object(row, withBody = false) {
  if (!row) return null;
  const meta = JSON.parse(row.meta);
  const http = {...meta.httpMetadata};
  if (http.cacheExpiry) http.cacheExpiry = new Date(http.cacheExpiry);
  const sha256 = Uint8Array.from(meta.sha256.match(/../g), value => parseInt(value,16)).buffer;
  const result = {key:row.key,size:row.size,version:meta.version,etag:meta.etag,httpEtag:`"${meta.etag}"`,uploaded:new Date(meta.uploaded),httpMetadata:http,customMetadata:meta.customMetadata,checksums:{sha256},storageClass:'Standard',
    writeHttpMetadata(headers) { for (const [name,value] of Object.entries(http)) headers.set(httpFields[name],value instanceof Date ? value.toUTCString() : value); },
  };
  if (withBody) {
    const response = new Response(row.body);
    Object.assign(result,{body:response.body,arrayBuffer:()=>response.arrayBuffer(),text:()=>response.text(),json:()=>response.json(),blob:()=>response.blob()});
    Object.defineProperty(result,'bodyUsed',{get:()=>response.bodyUsed});
  }
  return result;
}
export function r2(env) {
  const store = binding(env,'r2');
  return Object.freeze({
    async put(name, value, opts = {}) {
      key(name); options(opts,['httpMetadata','customMetadata','sha256']);
      const http = httpMetadata(opts.httpMetadata);
      const custom = opts.customMetadata ?? {};
      if (!custom || typeof custom !== 'object' || Array.isArray(custom) || Object.values(custom).some(value=>typeof value !== 'string')) throw new TypeError('Invalid custom metadata');
      json({http,custom});
      const data = await bytes(value);
      const digest = hex(await crypto.subtle.digest('SHA-256',data));
      const expected = opts.sha256 === undefined ? digest : typeof opts.sha256 === 'string' ? opts.sha256.toLowerCase() : hex(opts.sha256);
      if (expected !== digest) throw new Error('R2 SHA-256 mismatch');
      const meta = json({httpMetadata:http,customMetadata:custom,sha256:digest,etag:hex(await crypto.subtle.digest('MD5',data)),uploaded:Date.now(),version:crypto.randomUUID()});
      await store.call('put',name,data,meta,null);
      return r2Object({key:name,size:data.byteLength,meta});
    },
    async get(name, opts = {}) { key(name); options(opts,[]); return r2Object(await store.call('get',name),true); },
    async head(name) { key(name); return r2Object(await store.call('get',name,false)); },
    async delete(names) { const list = Array.isArray(names) ? names : [names]; list.forEach(name=>key(name)); await store.call('remove',list); },
    async list(opts = {}) {
      const query = page(opts,store.scope,'r2');
      const rows = await store.call('list',query);
      const more = rows.length > query.limit;
      const selected = rows.slice(0,query.limit);
      return {objects:selected.map(row=>r2Object(row)),truncated:more,delimitedPrefixes:[],...(more ? {cursor:cursor(store.scope,'r2',query.prefix,selected.at(-1).key)} : {})};
    },
  });
}
