import { WorkerEntrypoint } from "cloudflare:workers";
import { SignJWT, jwtVerify } from "jose";

/** Private service entrypoint. Never available through the public Workshop RPC capability. */
export class MilySessionControl extends WorkerEntrypoint<Cloudflare.Env & { MILY_REVOCATION_KEY?: string }> {
  async fetch(request: Request): Promise<Response> {
    const headers = { "Cache-Control": "no-store" };
    try {
      if (request.method !== "POST" || new URL(request.url).pathname !== "/revoke" ||
          request.headers.has("Origin") || request.headers.has("Cookie") || request.headers.has("Transfer-Encoding") ||
          (request.headers.get("Content-Length") ?? "0") !== "0") return Response.json({ error: "invalid_request" }, { status: 400, headers });
      const rawKey = this.env.MILY_REVOCATION_KEY;
      if (!rawKey || !/^[a-f0-9]{64}$/.test(rawKey)) throw new Error("Missing revocation key");
      const key = Uint8Array.fromHex(rawKey);
      const auth = request.headers.get("Authorization") ?? "";
      if (!/^Bearer [A-Za-z0-9_.-]{1,2048}$/.test(auth)) return Response.json({ error: "unauthorized" }, { status: 401, headers });
      const { payload: p, protectedHeader: h } = await jwtVerify(auth.slice(7), key,
        { algorithms: ["HS256"], issuer: "mily-monitor-control", audience: "mily-workshop-control", typ: "JWT",
          requiredClaims: ["sub", "jti", "iat", "exp", "revision", "operation"] });
      const now = Math.floor(Date.now() / 1000);
      if (Object.keys(p).sort().join() !== "aud,exp,iat,iss,jti,operation,revision,sub" ||
          Object.keys(h).sort().join() !== "alg,kid,typ" || h.kid !== "p0-revocation-v1" ||
          !Number.isSafeInteger(p.iat) || !Number.isSafeInteger(p.exp) || p.exp! - p.iat! !== 30 || p.iat! > now ||
          typeof p.sub !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$/.test(p.sub) ||
          typeof p.jti !== "string" || !/^[a-f0-9-]{36}$/.test(p.jti) ||
          typeof p.revision !== "number" || !Number.isSafeInteger(p.revision) || p.revision < 1 ||
          (p.operation !== "revoke" && p.operation !== "disable")) throw new Error("Invalid command");
      const receipt = await this.ctx.exports.UserDurableObject.getByName(p.sub)
        .applyMilyRevocation(p.jti, p.revision, p.operation);
      const issued = Math.floor(Date.now() / 1000);
      const signed = await new SignJWT({ ...receipt, sub: p.sub, jti: p.jti })
        .setProtectedHeader({ alg: "HS256", typ: "JWT", kid: "p0-revocation-v1" })
        .setIssuer("mily-workshop-control").setAudience("mily-monitor-control")
        .setIssuedAt(issued).setExpirationTime(issued + 30).sign(key);
      return Response.json({ receipt: signed }, { headers });
    } catch {
      // Never echo a token, subject assertion, upstream error, or secret to callers.
      return Response.json({ error: "revocation_not_confirmed" }, { status: 403, headers });
    }
  }
}
