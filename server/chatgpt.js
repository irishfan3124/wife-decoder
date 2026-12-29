// Sign in with ChatGPT and requests on the user's ChatGPT plan.
// Follows https://developers.openai.com/siwc/token-sharing-open-source
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRemoteJWKSet, jwtVerify } from "jose";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { systems, userMessage } from "../src/prompts.js";
import { schemas } from "./schemas.js";

const APP_NAME = "Wife Decoder";
const RESOURCE = "https://api.openai.com/v1";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const DEAD_SESSION = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

/** An error whose message is meant for the user. `action` tells the page what to offer. */
export class AppError extends Error {
  constructor(message, { status = 502, action } = {}) {
    super(message);
    this.status = status;
    this.action = action;
  }
}

const signInAgain = () => new AppError("Your ChatGPT sign-in has ended. Sign in again.", { status: 401, action: "signin" });
const random = () => randomBytes(32).toString("base64url");
const timeout = () => AbortSignal.timeout(20_000);

function apiError(code, status) {
  if (code === "subscription_sharing_usage_limit_exceeded")
    return new AppError("You've reached a usage limit on your ChatGPT plan or for this app.", { status: 429, action: "usage" });
  if (code === "subscription_sharing_user_not_eligible")
    return new AppError("This ChatGPT account can't use its plan in other apps. Try another account.", { status: 403 });
  if (code === "subscription_sharing_usage_unavailable" || code === "subscription_sharing_user_unavailable" || status === 503)
    return new AppError("ChatGPT is having trouble right now. Try again shortly.", { status: 503 });
  if (status === 429) return new AppError("Too many requests right now. Wait a minute, then try again.", { status: 429 });
  if (status === 403) return new AppError("ChatGPT didn't allow this request for your account or region.", { status: 403 });
  return new AppError(`ChatGPT returned an error${code ? ` (${code})` : status ? ` (${status})` : ""}. Try again.`);
}

export class ChatGPT {
  #file;
  #auth;
  #api;
  #jwks;
  #data; // { hostId, active, accounts: { [clientId]: { sub, email, plan, tokens? } } }
  #pending = null;
  #refreshing = new Map();
  #models = new Map();
  #writing = Promise.resolve();

  constructor({ dataDir, auth = "https://auth.openai.com", api = "https://api.openai.com/v1" }) {
    this.#file = path.join(dataDir, "accounts.json");
    this.#auth = auth;
    this.#api = api;
    this.#jwks = createRemoteJWKSet(new URL(`${auth}/.well-known/jwks.json`));
  }

  async load() {
    try {
      this.#data = JSON.parse(await readFile(this.#file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error(`Couldn't read ${this.#file}: ${error.message}`);
      this.#data = { hostId: `urn:uuid:${randomUUID()}`, active: null, accounts: {} };
      await this.#save();
    }
    return this;
  }

  // Written to a temporary file first, so a crash can't leave half a file.
  #save() {
    const text = JSON.stringify(this.#data, null, 2);
    this.#writing = this.#writing
      .catch(() => {})
      .then(async () => {
        await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
        await writeFile(`${this.#file}.tmp`, text, { mode: 0o600 });
        await rename(`${this.#file}.tmp`, this.#file);
      });
    return this.#writing;
  }

  status() {
    const { active, accounts } = this.#data;
    const account = accounts[active];
    return {
      account: account?.tokens ? { id: active, email: account.email, plan: account.plan } : null,
      saved: Object.entries(accounts).map(([id, a]) => ({ id, email: a.email })),
    };
  }

  /* ---------- Sign in ---------- */

  /** Returns the OpenAI address to open. Pass a saved account's ID to sign back in to it. */
  startLogin(redirectUri, savedId) {
    const saved = this.#data.accounts[savedId];
    const attempt = { state: random(), nonce: random(), verifier: random(), redirectUri, savedId: saved && savedId };
    this.#pending = attempt;
    const url = new URL(`${this.#auth}/api/accounts/authorize`);
    url.search = new URLSearchParams({
      ...(saved
        ? { client_id: savedId, login_hint: saved.email, ...(saved.plan ? {} : { prompt: "consent" }) }
        : { client_id: "dynamic_agent_client", agent_name_hint: APP_NAME }),
      ext_agent_host_id: this.#data.hostId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: SCOPES,
      resource: RESOURCE,
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
    });
    return url.href;
  }

  /** Handles OpenAI's redirect. Resolves to "welcome", "ok", "denied" or "noplan". */
  async finishLogin(params) {
    const attempt = this.#pending;
    if (!attempt || params.get("state") !== attempt.state) throw new Error("Unknown sign-in attempt");
    this.#pending = null; // each attempt works once
    if (params.has("iss") && params.get("iss") !== this.#auth) throw new Error("Unexpected issuer");
    if (params.get("error") === "access_denied") return "denied";
    if (params.has("error")) throw new Error(`Sign-in returned ${params.get("error")}`);

    const issued = params.get("client_id");
    const clientId = attempt.savedId ?? issued;
    if (!clientId || clientId === "dynamic_agent_client") throw new Error("No client ID was issued");
    if (issued && issued !== clientId) throw new Error("Client ID changed during sign-in");

    const token = await this.#token({
      grant_type: "authorization_code",
      client_id: clientId,
      code: params.get("code") ?? "",
      code_verifier: attempt.verifier,
      redirect_uri: attempt.redirectUri,
      resource: RESOURCE,
    });
    const { payload } = await jwtVerify(token.id_token, this.#jwks, {
      issuer: this.#auth,
      audience: clientId,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "exp"],
    });
    if (payload.nonce !== attempt.nonce) throw new Error("Nonce mismatch");
    const previous = this.#data.accounts[clientId];
    if (previous && previous.sub !== payload.sub) throw new Error("Signed in to a different account");

    const plan = (token.scope ?? "").split(" ").includes(PLAN_SCOPE);
    this.#data.accounts[clientId] = {
      sub: payload.sub,
      email: payload.email ?? "ChatGPT account",
      plan,
      tokens: this.#tokens(token),
    };
    this.#data.active = clientId;
    await this.#save();
    if (!plan) return "noplan";
    return previous?.plan ? "ok" : "welcome";
  }

  /** Resolves to false if OpenAI couldn't confirm that the session was ended. */
  async signOut() {
    const { active, accounts } = this.#data;
    const refresh = accounts[active]?.tokens?.refresh;
    let revoked = true;
    if (refresh) {
      revoked = await fetch(`${this.#auth}/api/accounts/oauth/revoke`, {
        method: "POST",
        body: new URLSearchParams({ token: refresh, token_type_hint: "refresh_token", client_id: active }),
        signal: timeout(),
      }).then((r) => r.ok, () => false);
    }
    if (accounts[active]) delete accounts[active].tokens;
    this.#data.active = null;
    await this.#save();
    return revoked;
  }

  /* ---------- Tokens ---------- */

  #tokens(t, old = {}) {
    return {
      access: t.access_token,
      refresh: t.refresh_token ?? old.refresh,
      expires: Date.now() + (t.expires_in ?? 3600) * 1000,
    };
  }

  async #token(fields) {
    const response = await fetch(`${this.#auth}/api/accounts/oauth/token`, {
      method: "POST",
      body: new URLSearchParams(fields),
      signal: timeout(),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = typeof body.error === "string" ? body.error : body.error?.code;
      throw Object.assign(new Error(`Token request failed: ${response.status} ${code ?? ""}`), { code });
    }
    return body;
  }

  async #accessToken(clientId, force = false) {
    const account = this.#data.accounts[clientId];
    if (!account?.tokens) throw signInAgain();
    if (!force && account.tokens.expires - Date.now() > 120_000) return account.tokens.access;
    // Refresh tokens work once, so simultaneous requests share one refresh.
    if (!this.#refreshing.has(clientId)) {
      this.#refreshing.set(clientId, this.#refresh(clientId, account).finally(() => this.#refreshing.delete(clientId)));
    }
    return this.#refreshing.get(clientId);
  }

  async #refresh(clientId, account) {
    const old = account.tokens;
    try {
      const token = await this.#token({
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: old.refresh,
        resource: RESOURCE,
      });
      if (account.tokens !== old) throw signInAgain(); // signed out meanwhile
      account.tokens = this.#tokens(token, old);
      if (token.scope) account.plan = token.scope.split(" ").includes(PLAN_SCOPE);
      await this.#save();
      return account.tokens.access;
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (!DEAD_SESSION.has(error.code)) throw new AppError("Couldn't reach ChatGPT. Check your connection, then try again.");
      if (account.tokens === old) delete account.tokens;
      await this.#save();
      throw signInAgain();
    }
  }

  /* ---------- Requests ---------- */

  async #model(clientId, accessToken) {
    const cached = this.#models.get(clientId);
    if (cached?.until > Date.now()) return cached.slug;
    const response = await fetch(`${this.#api}/models`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: timeout(),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw Object.assign(new Error("Model list failed"), { status: response.status, code: body.error?.code });
    }
    // OpenAI's order puts its suggested model first.
    const { models = [] } = await response.json();
    const slug = models.find((m) => m.visibility === "list")?.slug;
    if (!slug) throw new AppError("This ChatGPT account has no models available to other apps.", { status: 403 });
    this.#models.set(clientId, { slug, until: Date.now() + 600_000 });
    return slug;
  }

  async translate(mode, fields, signal) {
    const clientId = this.#data.active;
    const account = this.#data.accounts[clientId];
    if (!account?.tokens) throw new AppError("Continue with ChatGPT first.", { status: 401, action: "signin" });
    if (!account.plan) throw new AppError("Allow this app to use your ChatGPT plan, then try again.", { status: 403, action: "signin" });

    for (let attempt = 0; ; attempt++) {
      const accessToken = await this.#accessToken(clientId, attempt > 0);
      try {
        return await this.#respond(clientId, accessToken, mode, fields, signal);
      } catch (error) {
        if (error instanceof AppError || signal?.aborted) throw error;
        if (error.status === 401 && attempt === 0) continue; // try once more with a fresh token
        if (error.status === 401) throw signInAgain();
        if (error.status === undefined && !error.code) {
          throw new AppError("Couldn't reach ChatGPT. Check your connection, then try again.");
        }
        throw apiError(error.code, error.status);
      }
    }
  }

  async #respond(clientId, accessToken, mode, fields, signal) {
    const model = await this.#model(clientId, accessToken);
    const client = new OpenAI({ apiKey: accessToken, baseURL: this.#api, maxRetries: 0, timeout: 90_000 });
    const stream = await client.responses.create(
      {
        model,
        instructions: systems[mode],
        input: [{ role: "user", content: userMessage(mode, fields) }],
        text: { format: zodTextFormat(schemas[mode], mode) },
        store: false,
        stream: true,
      },
      { signal },
    );
    let text = "";
    let refused = false;
    let completed = false;
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") text += event.delta;
      else if (event.type === "response.refusal.delta") refused = true;
      else if (event.type === "response.completed") completed = true;
      else if (event.type === "response.failed") throw apiError(event.response.error?.code);
      else if (event.type === "error") throw apiError(event.code);
    }
    if (refused) throw new AppError("ChatGPT declined to work on this message. Try rewording it.", { status: 422 });
    let answer;
    try {
      answer = schemas[mode].parse(JSON.parse(text));
    } catch {
      completed = false;
    }
    if (!completed) throw new AppError("The answer came back incomplete. Try again.");
    return answer;
  }
}
