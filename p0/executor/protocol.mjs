// Fixed host policy. No caller-provided limits, paths, binaries or network destinations.
export const POLICY = Object.freeze({ codeBytes: 65536, outputBytes: 16384, responseBytes: 24576,
  wallMs: 4000, cpuSoftSeconds: 1, cpuHardSeconds: 2,
  hardMemoryBytes: 192 * 1024 * 1024, totalMemoryBytes: 384 * 1024 * 1024, sampleMs: 20, maxActive: 2, maxRequests: 4, maxRecent: 32 });
export function parseExecution(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 1 || typeof value.code !== 'string' ||
      !value.code.trim() || Buffer.byteLength(value.code) > POLICY.codeBytes) throw new Error('INVALID_EXECUTION');
  return value.code;
}
export function parseStatus(text) {
  const rss = /^VmRSS:\s+(\d+) kB$/m.exec(text);
  if (!rss || !Number.isSafeInteger(Number(rss[1]) * 1024)) throw new Error('RESOURCE_UNAVAILABLE');
  return Number(rss[1]) * 1024;
}
export async function readLimited(stream, max) {
  const chunks=[]; let bytes=0;
  for await (const chunk of stream) {
    const data=Buffer.from(chunk); bytes+=data.length;
    if(bytes>max) throw new Error('INPUT_LIMIT');
    chunks.push(data);
  }
  return Buffer.concat(chunks).toString('utf8');
}
