// A stand-in for OpenAI's sign-in and Responses API that checks what the app sends.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

export async function fakeOpenAI() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const fake = {
    scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    deny: false,
    claims: {}, // overrides for the next ID token
    reply: null, // (send, body) => void
    calls: { authorize: [], token: [], revoke: [], responses: [] },
    access: null,
    refresh: null,
  };
  let grant;
  let n = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, fake.url);
    let body = "";
    for await (const chunk of req) body += chunk;
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      if (url.pathname === "/.well-known/jwks.json")
        return json(200, { keys: [{ ...(await exportJWK(publicKey)), kid: "k", alg: "RS256", use: "sig" }] });

      if (url.pathname === "/api/accounts/authorize") {
        const q = Object.fromEntries(url.searchParams);
        fake.calls.authorize.push(q);
        const back = new URL(q.redirect_uri);
        back.searchParams.set("state", q.state);
        if (fake.deny) back.searchParams.set("error", "access_denied");
        else {
          const isNew = q.client_id === "dynamic_agent_client";
          grant = { ...q, client_id: isNew ? `oaiapp_${++n}` : q.client_id, code: `code_${++n}` };
          back.searchParams.set("code", grant.code);
          if (isNew) back.searchParams.set("client_id", grant.client_id);
        }
        res.writeHead(302, { location: back.href });
        return res.end();
      }

      const form = Object.fromEntries(new URLSearchParams(body));
      if (url.pathname === "/api/accounts/oauth/token") {
        fake.calls.token.push(form);
        if (form.grant_type === "authorization_code") {
          assert.equal(form.code, grant.code);
          assert.equal(form.client_id, grant.client_id);
          assert.equal(form.redirect_uri, grant.redirect_uri);
          assert.equal(createHash("sha256").update(form.code_verifier).digest("base64url"), grant.code_challenge);
        } else if (form.refresh_token !== fake.refresh) return json(400, { error: "invalid_grant" });
        fake.access = `access_${++n}`;
        fake.refresh = `refresh_${++n}`;
        const claims = { sub: "user_1", email: "sam@example.com", nonce: grant.nonce, iss: fake.url, aud: form.client_id, ...fake.claims };
        fake.claims = {};
        const id_token = await new SignJWT(claims)
          .setProtectedHeader({ alg: "RS256", kid: "k" })
          .setIssuedAt()
          .setExpirationTime("1h")
          .sign(privateKey);
        return json(200, { access_token: fake.access, refresh_token: fake.refresh, id_token, expires_in: 3600, scope: fake.scope });
      }
      if (url.pathname === "/api/accounts/oauth/revoke") {
        fake.calls.revoke.push(form);
        return json(200, {});
      }

      if (req.headers.authorization !== `Bearer ${fake.access}`) return json(401, { detail: "bad token" });
      if (url.pathname === "/v1/models")
        return json(200, { models: [{ slug: "hidden", visibility: "hide" }, { slug: "gpt-test", visibility: "list" }] });
      if (url.pathname === "/v1/responses") {
        const request = JSON.parse(body);
        fake.calls.responses.push(request);
        const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        if (fake.status) return json(fake.status.code, fake.status.body);
        res.writeHead(200, { "content-type": "text/event-stream" });
        await fake.reply(send, request);
        return res.end();
      }
      json(404, {});
    } catch (error) {
      json(500, { error: String(error) });
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => (server.close(), server.closeAllConnections());
  return fake;
}

export const answer = (value) => (send) => {
  const text = JSON.stringify(value);
  send({ type: "response.output_text.delta", delta: text.slice(0, 9) });
  send({ type: "response.output_text.delta", delta: text.slice(9) });
  send({ type: "response.completed", response: {} });
};
