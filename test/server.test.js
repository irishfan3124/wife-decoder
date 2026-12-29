import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { startServer } from "../server/index.js";
import { answer, fakeOpenAI } from "./fake-openai.js";

const softened = { rewrite: "On it tonight 👍", shorter: "On it!", stings: [], heads_up: "" };
let openai, app, dataDir;

before(async () => (openai = await fakeOpenAI()));
after(() => openai.close());
beforeEach(async () => {
  await app?.close();
  dataDir = await mkdtemp(path.join(os.tmpdir(), "wife-decoder-"));
  Object.assign(openai, { deny: false, claims: {}, status: null, reply: answer(softened) });
  openai.scope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
  for (const key of Object.keys(openai.calls)) openai.calls[key] = [];
  app = await start();
});
after(() => app.close());

const start = () => startServer({ dataDir, auth: openai.url, api: `${openai.url}/v1` });
const post = async (route, data = {}, headers = {}) => {
  const r = await fetch(`${app.origin}/api/${route}`, { method: "POST", body: JSON.stringify(data), headers: { origin: app.origin, ...headers } });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const status = async () => (await fetch(`${app.origin}/api/status`)).json();
const follow = async (url) => (await fetch(url, { redirect: "manual" })).headers.get("location");
const signIn = async (account) => follow(await follow((await post("login", { account })).body.url));
const translate = () => post("translate", { mode: "soften", fields: { draft: "Whatever — I'll do it", tone: "warm" } });
const saved = async () => JSON.parse(await readFile(path.join(dataDir, "accounts.json"), "utf8"));

test("signs in, translates on the plan, and keeps tokens out of the page", async () => {
  assert.equal(await signIn(), "/#welcome");
  const q = openai.calls.authorize[0];
  assert.equal(q.client_id, "dynamic_agent_client");
  assert.equal(q.agent_name_hint, "Wife Decoder");
  assert.match(q.ext_agent_host_id, /^urn:uuid:/);
  assert.match(q.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);

  const s = await status();
  assert.equal(s.account.email, "sam@example.com");
  assert.doesNotMatch(JSON.stringify(s), /access_|refresh_/);

  assert.deepEqual(await translate(), { status: 200, body: softened });
  const sent = openai.calls.responses[0];
  assert.equal(sent.model, "gpt-test");
  assert.equal(sent.store, false);
  assert.equal(sent.stream, true);
  assert.equal(sent.text.format.type, "json_schema");
  assert.match(sent.input[0].content, /Whatever — I'll do it/);
});

test("stays signed in after a restart, and refreshes once for simultaneous requests", async () => {
  await signIn();
  await app.close();
  app = await start();
  openai.access = "expired elsewhere"; // the saved token now gets a 401
  const results = await Promise.all([translate(), translate(), translate()]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
  assert.equal(openai.calls.token.filter((t) => t.grant_type === "refresh_token").length, 1);
  const { accounts, active } = await saved();
  assert.equal(accounts[active].tokens.refresh, openai.refresh);
});

test("asks to sign in again when the session is dead", async () => {
  await signIn();
  openai.access = openai.refresh = "gone";
  const r = await translate();
  assert.equal(r.status, 401);
  assert.equal(r.body.action, "signin");
  assert.equal((await status()).account, null);
});

test("signing out revokes the session; signing back in reuses the registration", async () => {
  await signIn();
  const { refresh } = openai;
  const { id } = (await status()).account;
  assert.equal((await post("logout")).body.revoked, true);
  assert.equal(openai.calls.revoke[0].token, refresh);
  assert.doesNotMatch(JSON.stringify(await saved()), /access_|refresh_/);
  assert.equal(await signIn(id), "/#ok");
  assert.equal(openai.calls.authorize[1].client_id, id);
  assert.equal(openai.calls.authorize[1].agent_name_hint, undefined);
});

test("handles declined access and declined plan use", async () => {
  openai.deny = true;
  assert.equal(await signIn(), "/#denied");
  assert.equal(openai.calls.token.length, 0);
  openai.deny = false;
  openai.scope = "openid profile email";
  assert.equal(await signIn(), "/#noplan");
  assert.equal((await translate()).body.action, "signin");
  assert.equal(openai.calls.responses.length, 0);
});

test("rejects forged or replayed sign-ins", async () => {
  assert.equal(await follow(`${app.origin}/auth/callback?code=x&state=y&client_id=z`), "/#failed");
  for (const claims of [{ nonce: "wrong" }, { aud: "other" }, { iss: "https://evil.example" }]) {
    openai.claims = claims;
    assert.equal(await signIn(), "/#failed");
  }
  assert.equal((await status()).account, null);
  const callback = await follow((await post("login")).body.url);
  assert.equal(await follow(callback), "/#welcome");
  assert.equal(await follow(callback), "/#failed");
});

test("won't swap a saved account for a different person", async () => {
  await signIn();
  const { id } = (await status()).account;
  openai.claims = { sub: "user_2" };
  assert.equal(await signIn(id), "/#failed");
});

test("explains usage limits and incomplete answers", async () => {
  await signIn();
  openai.reply = (send) =>
    send({ type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded" } } });
  assert.equal((await translate()).body.action, "usage");
  openai.status = { code: 429, body: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "x" } } };
  assert.equal((await translate()).body.action, "usage");
  openai.status = null;
  openai.reply = (send) => send({ type: "response.output_text.delta", delta: JSON.stringify(softened) });
  assert.match((await translate()).body.message, /incomplete/);
  openai.reply = answer({ rewrite: "missing the rest" });
  assert.match((await translate()).body.message, /incomplete/);
});

test("refuses other websites, other host names and files outside the app", async () => {
  await signIn();
  assert.equal((await post("translate", {}, { origin: "https://evil.example" })).status, 403);
  assert.equal((await fetch(`${app.origin}/api/logout`, { method: "POST" })).status, 403);
  const raw = (options) =>
    new Promise((resolve) => http.get({ host: "127.0.0.1", port: new URL(app.origin).port, ...options }, (r) => (r.resume(), resolve(r.statusCode))));
  assert.equal(await raw({ path: "/api/status", headers: { host: "evil.example" } }), 403);
  assert.equal(await raw({ path: "/..%2fserver%2findex.js" }), 404);
  assert.equal(await raw({ path: "/%2e%2e/src/prompts.js" }), 404);
  assert.equal(await raw({ path: "/%zz" }), 500);
});
