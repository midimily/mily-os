// The caller chooses the manifest. It can only reference bounded, sibling JSON fixtures.
import {closeSync, constants, fstatSync, lstatSync, openSync, readSync} from 'node:fs';
import {createHash} from 'node:crypto';

function fail(code) { throw new Error(code); }

// JSON.parse accepts duplicate keys (including escaped aliases). Reject ambiguous input
// before validating the object or computing a diff. JSON syntax is checked by the parser.
function uniqueKeys(text) {
  const stack = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]/g)) {
    if (token === '{' || token === '[') {
      if (stack.length >= 24) fail('too_deep');
      stack.push(new Set());
    } else if (token.endsWith(':')) {
      const name = JSON.parse(token.slice(0, -1));
      const keys = stack.at(-1);
      if (keys.has(name)) fail('duplicate_key');
      keys.add(name);
    } else if (token === '}' || token === ']') stack.pop();
  }
}

export function parseJson(data) {
  let text, value;
  try {
    text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(data);
    value = JSON.parse(text);
  } catch { fail('invalid_json'); }
  uniqueKeys(text);
  return value;
}

export function readJson(path, limit = 4096, includeText = false) {
  let fd, data;
  try {
    if (!lstatSync(path).isFile()) fail('invalid_file');
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) fail('invalid_file');
    if (info.size > limit) fail('file_too_large');
    const bytes = Buffer.alloc(limit + 1);
    let size = 0;
    while (size <= limit) {
      const count = readSync(fd, bytes, size, bytes.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > limit) fail('file_too_large');
    data = bytes.subarray(0, size);
  } catch (error) {
    fail(error.message === 'file_too_large' ? 'file_too_large' : 'invalid_file');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const result = {value:parseJson(data), sha256:createHash('sha256').update(data).digest('hex')};
  if (includeText) result.text = data.toString('utf8');
  return result;
}
