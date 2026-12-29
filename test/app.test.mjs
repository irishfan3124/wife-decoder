// Runs the built site in Chrome with the Claude API stubbed. Run `npm run build` first.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = await preview({ preview: { port: 4199, strictPort: true }, logLevel: "error" });
const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"]);
const page = await context.newPage();
const problems = [];
page.on("pageerror", (e) => problems.push(e.message));
page.on("console", (m) => m.type() === "error" && !/status of 4/.test(m.text()) && problems.push(m.text()));

const soften = {
  rewrite: "Got it, I'll sort it out tonight.",
  shorter: "On it!",
  stings: [{ phrase: "Whatever", why: "<img src=x onerror=alert(1)>" }],
  heads_up: "",
};
const decode = {
  likely_meaning: "She means exactly what she says.",
  tone: "Neutral",
  confidence: "high",
  clues: [],
  other_readings: ["She's in a rush."],
  reply: "Sounds good!",
  ask: "Anything else we need?",
  heads_up: "",
};
let requests = [];
let respond;
const ok = (body, stop_reason = "end_turn") => ({
  status: 200,
  json: {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-6",
    content: [{ type: "text", text: JSON.stringify(body) }],
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  },
});
await page.route("https://api.anthropic.com/**", async (route) => {
  requests.push(route.request());
  const { status, json } = await respond();
  await route.fulfill({ status, json, headers: { "access-control-allow-origin": "*" } });
});
const result = () => page.locator("#result").innerText();
const idle = () => page.waitForFunction(() => !document.getElementById("go").disabled);

try {
  await page.goto("http://localhost:4199/");
  assert.match(await result(), /^Example/);

  // Nothing typed, then no key: explains what to do and sends nothing.
  await page.click("#go");
  assert.match(await page.innerText("#error"), /first/);
  await page.fill("#draft", "Whatever, I'll do it.");
  await page.click("#go");
  assert.match(await page.innerText("#error"), /API key/);
  assert.equal(requests.length, 0);

  // The prompt works without a key.
  await page.click("#copy-prompt");
  await page.waitForFunction(() => document.getElementById("copy-prompt").textContent === "Copied");
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(prompt, /Whatever, I'll do it\./);

  // Save a key for this tab only.
  await page.fill("#key-input", "sk-ant-test");
  await page.click("#key-form button[type=submit]");
  assert.deepEqual(await page.evaluate(() => [sessionStorage.length, localStorage.length]), [1, 0]);

  // Soften. Model output must be shown as text, not HTML.
  respond = () => ok(soften);
  await page.click("#go");
  await page.getByText(soften.rewrite).waitFor();
  assert.doesNotMatch(await result(), /Example/);
  assert.equal(await page.locator("#result img").count(), 0);
  const sent = requests[0].postDataJSON();
  assert.equal(sent.model, "claude-opus-5-6");
  assert.equal(sent.fallbacks, "default");
  assert.equal(sent.output_config.format.type, "json_schema");
  assert.equal((await requests[0].allHeaders()).authorization, "Bearer sk-ant-test");
  assert.match(requests[0].headers()["anthropic-beta"], /server-side-fallback-2026-07-01/);

  // Decode, then carry her message over to write a reply.
  respond = () => ok(decode);
  await page.getByText("Decode her text").click();
  await page.fill("#message", "Pick up milk please");
  await page.click("#go");
  await page.getByText(decode.likely_meaning).waitFor();
  await page.getByText("Write my own reply").click();
  assert.equal(await page.inputValue("#hers"), "Pick up milk please");
  assert.match(await result(), /sort it out tonight/); // each mode keeps its own result

  // Failures keep the draft and explain themselves.
  const error = (status, type) => ({ status, json: { type: "error", error: { type, message: "x" } } });
  for (const [reply, expected] of [
    [error(401, "authentication_error"), /wasn't accepted/],
    [ok(soften, "refusal"), /declined/],
    [ok(soften, "schema_enforcement_failed"), /incomplete/],
    [{ ...ok(soften), json: { ...ok(soften).json, content: [{ type: "text", text: '{"rewrite": "cut' }] } }, /garbled|incomplete/],
  ]) {
    respond = () => reply;
    await page.click("#go");
    await idle();
    assert.match(await page.innerText("#error"), expected);
    assert.equal(await page.inputValue("#draft"), "Whatever, I'll do it.");
  }

  // An answer that arrives after switching modes is dropped.
  let release;
  respond = () => new Promise((r) => (release = () => r(ok({ ...soften, rewrite: "LATE" }))));
  await page.click("#go");
  while (!release) await page.waitForTimeout(20);
  await page.getByText("Decode her text").click();
  release();
  await page.waitForTimeout(200);
  await page.getByText("Soften my text").click();
  assert.doesNotMatch(await result(), /LATE/);

  await page.click("#key-status");
  await page.click("#key-forget");
  assert.equal(await page.evaluate(() => sessionStorage.length + localStorage.length), 0);

  // No sideways scrolling on a small phone.
  await page.setViewportSize({ width: 360, height: 740 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 360));

  assert.deepEqual(problems, []);
  console.log("All checks passed");
} finally {
  await browser.close();
  await server.close();
}
