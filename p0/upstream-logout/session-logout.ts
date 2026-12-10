/** Cookie-free, same-origin proof of possession of exactly the credential being ended. */
export async function endMilyBrowserSession(request: Request,
    end: (username: string, token: string) => Promise<void>): Promise<Response> {
  const headers = {"Cache-Control": "no-store", "Content-Type": "application/json"};
  const denied = (status: number, error: string) => Response.json({error}, {status, headers});
  const url = new URL(request.url);
  if (request.method !== "POST") return new Response(null, {status: 405, headers: {...headers, Allow: "POST"}});
  if (url.search) return denied(400, "invalid_logout_request");
  if (request.headers.get("Origin") !== url.origin || request.headers.get("Sec-Fetch-Site") !== "same-origin" ||
      request.headers.get("X-Mily-Request") !== "logout" || request.headers.has("Cookie")) {
    return denied(403, "invalid_logout_origin");
  }
  const match = /^Bearer ([a-z][a-z0-9_]{0,127}):([A-Za-z0-9+/]{43}=)$/.exec(request.headers.get("Authorization") ?? "");
  if (!match) return denied(401, "invalid_logout_credential");
  // Reject alternate encodings of the same secret, before touching any user's storage.
  if (Uint8Array.fromBase64(match[2]).toBase64() !== match[2]) return denied(401, "invalid_logout_credential");
  if (request.headers.has("Content-Length") && request.headers.get("Content-Length") !== "0") {
    return denied(400, "invalid_logout_request");
  }
  // workerd represents even a zero-byte POST as a stream. Read at most one chunk,
  // with a deadline, and reject any payload rather than buffering an arbitrary body.
  if (request.body) {
    const reader = request.body.getReader();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const empty = await Promise.race([
        reader.read().then(chunk => chunk.done === true),
        new Promise<boolean>(resolve => {timer = setTimeout(() => resolve(false), 1000)}),
      ]);
      if (!empty) return denied(400, "invalid_logout_request");
    } catch { return denied(400, "invalid_logout_request"); }
    finally { clearTimeout(timer); void reader.cancel().catch(() => {}); }
  }
  try { await end(match[1], match[2]); }
  catch { return denied(503, "logout_unconfirmed"); }
  // An absent credential satisfies the same postcondition; retries disclose no account state.
  return new Response(null, {status: 204, headers});
}
