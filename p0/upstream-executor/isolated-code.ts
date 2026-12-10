/** Fixed private executor bridge; never fall back to dynamic code in the Workshop process. */
export async function executeIsolatedCode(env: Cloudflare.Env, code: string,
    onOutputText?: (delta: string) => void, stopSignal?: AbortSignal): Promise<string> {
  if (!env.MILY_CODE_EXECUTOR || !env.MILY_EXECUTOR_KEY) throw new Error('MILY_EXECUTOR_UNAVAILABLE');
  if (new TextEncoder().encode(code).length > 65536) throw new Error('MILY_INPUT_LIMIT');
  let response: Response;
  try {
    response = await env.MILY_CODE_EXECUTOR.fetch('http://executor/execute', {
      method: 'POST', headers: { 'content-type': 'application/json',
        authorization: 'Bearer ' + env.MILY_EXECUTOR_KEY }, body: JSON.stringify({code}), signal: stopSignal,
    });
  } catch { throw new Error(stopSignal?.aborted ? 'MILY_EXECUTION_CANCELLED' : 'MILY_EXECUTOR_UNAVAILABLE'); }
  if (!response.ok) throw new Error(response.status === 429 ? 'MILY_EXECUTOR_BUSY' : 'MILY_EXECUTOR_UNAVAILABLE');
  const text = await response.text();
  if (new TextEncoder().encode(text).length > 24576) throw new Error('MILY_EXECUTOR_PROTOCOL');
  const result: unknown = JSON.parse(text);
  if (!result || typeof result !== 'object' || !('ok' in result) || typeof result.ok !== 'boolean' ||
      !('output' in result) || typeof result.output !== 'string' || result.output.length > 16384) {
    throw new Error('MILY_EXECUTOR_PROTOCOL');
  }
  if (!result.ok) {
    const reason = 'error' in result && typeof result.error === 'string' &&
        /^[A-Z_]{1,40}$/.test(result.error) ? result.error : 'PROTOCOL';
    throw new Error('MILY_EXECUTION_' + reason + (reason === 'CODE_ERROR' ? ': ' + result.output : ''));
  }
  onOutputText?.(result.output);
  return result.output;
}
