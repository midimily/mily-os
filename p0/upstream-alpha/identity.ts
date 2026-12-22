import { WorkerEntrypoint } from "cloudflare:workers";

type AlphaEnv = Cloudflare.Env & { MILY_ALPHA_KEY?: string };
const headers = { "Cache-Control": "no-store" };
const reply = (status: number, error: string) => Response.json({ error }, { status, headers });

/** Private fixed identity protocol; no public RPC, Workspace, model or loader capability is minted. */
export class MilyAlphaIdentity extends WorkerEntrypoint<AlphaEnv> {
  protected provisioning = false;
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (!this.provisioning && url.pathname === "/revoke") return this.ctx.exports.MilySessionControl.fetch(request);
    if (request.method !== "POST" || url.search || !["/login", "/verify", ...(this.provisioning ? ["/enroll"] : ["/password", "/password-check"])].includes(url.pathname)) return reply(404, "feature_unavailable");
    if (!this.env.MILY_ALPHA_KEY || request.headers.get("Authorization") !== `Bearer ${this.env.MILY_ALPHA_KEY}` || request.headers.has("Origin") || request.headers.has("Cookie")) return reply(403, "identity_refused");
    if (request.headers.get("Content-Type") !== "application/json" || request.headers.has("Transfer-Encoding")) return reply(400, "invalid_request");
    const length = Number(request.headers.get("Content-Length"));
    if (!Number.isInteger(length) || length < 1 || length > 512) return reply(400, "invalid_request");
    try {
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength !== length) return reply(400, "invalid_request");
      const data = JSON.parse(new TextDecoder().decode(bytes));
      if (!data || Array.isArray(data) || Object.keys(data).sort().join() !== (url.pathname === "/verify" ? "credential" : url.pathname === "/password" ? "newPasswordHash,passwordHash,username" : "passwordHash,username")) return reply(400, "invalid_request");
      if (url.pathname === "/verify") {
        const match = /^([a-z][a-z0-9_]{0,127}):([A-Za-z0-9+/]{43}=)$/.exec(data.credential);
        if (!match || Uint8Array.fromBase64(match[2]).toBase64() !== match[2]) return reply(401, "invalid_login");
        const user = this.ctx.exports.UserDurableObject.getByName(match[1]);
        await user.authenticate(match[2]);
        const profile = await user.whoami();
        if (profile.type !== "user" || profile.id !== match[1]) return reply(401, "invalid_login");
        return Response.json({ subject: profile.id }, { headers });
      }
      if (typeof data.username !== "string" || !/^[a-z][a-z0-9_]{0,127}$/.test(data.username) || typeof data.passwordHash !== "string" || !/^[a-f0-9]{64}$/.test(data.passwordHash)) return reply(400, "invalid_request");
      const user = this.ctx.exports.UserDurableObject.getByName(data.username);
      const password = Uint8Array.fromHex(data.passwordHash);
      if (url.pathname === "/password") {
        if (typeof data.newPasswordHash !== "string" || !/^[a-f0-9]{64}$/.test(data.newPasswordHash) || data.passwordHash === data.newPasswordHash) return reply(400, "invalid_request");
        await user.changePassword(password, Uint8Array.fromHex(data.newPasswordHash));
        return Response.json({ changed: true }, { headers });
      }
      const token = url.pathname === "/enroll"
        ? await user.createAccount(data.username, data.username, password) : await user.login(password);
      if (!token) return reply(url.pathname === "/enroll" ? 409 : 401, "invalid_login");
      if (url.pathname === "/password-check") {
        await user.endMilySession(token);
        return Response.json({ checked: true }, { headers });
      }
      if (url.pathname === "/enroll") {
        await user.endMilySession(token);
        return Response.json({ enrolled: true }, { headers });
      }
      return Response.json({ credential: `${data.username}:${token}` }, { headers });
    } catch { return reply(401, "invalid_login"); }
  }
}

/** Only bound by the offline initializer; never included in the serving socket configuration. */
export class MilyAlphaProvisioner extends MilyAlphaIdentity {
  protected override provisioning = true;
}
