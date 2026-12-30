// Opens the built page in Chrome: as the local app, and as the public website.
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";
import { startServer } from "../server/index.js";
import { answer, fakeOpenAI } from "./fake-openai.js";

let browser;
before(async () => (browser = await chromium.launch({ channel: "chrome" })));
after(() => browser.close());

async function openPage(url) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
  await context.route("https://chatgpt.com/**", (r) => r.fulfill({ body: "ChatGPT" }));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/status of [45]/.test(m.text()) && problems.push(m.text()));
  await page.goto(url);
  return { page, context, problems };
}
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `test/${name}.png`, fullPage: true });
const fits = async (page) => {
  await page.setViewportSize({ width: 360, height: 740 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 360));
};

test("local app: sign in, soften, decode, sign out", async () => {
  const openai = await fakeOpenAI();
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "wife-decoder-"));
  const app = await startServer({ dataDir, auth: openai.url, api: `${openai.url}/v1` });
  try {
    const { page, problems } = await openPage(app.origin);
    const text = (id) => page.innerText(id);
    await page.getByText("No API key needed").waitFor();
    await shot(page, "local-signed-out");

    await page.fill("#draft", "Whatever, I'll do it.");
    await page.click("#go");
    await page.waitForFunction(() => /Continue with ChatGPT first/.test(document.getElementById("error").textContent));

    await page.getByRole("button", { name: "Continue with ChatGPT" }).click();
    await page.getByRole("button", { name: "Got it" }).waitFor();
    await shot(page, "local-welcome");
    await page.getByRole("button", { name: "Got it" }).click();
    assert.match(await text("#account"), /Using ChatGPT plan · sam@example\.com/);
    assert.equal(new URL(page.url()).hash, "");

    openai.reply = answer({
      rewrite: "Got it, I'll sort it out tonight.",
      shorter: "On it!",
      stings: [{ phrase: "Whatever", why: "<img src=x onerror=alert(1)>" }],
      heads_up: "",
    });
    await page.fill("#draft", "Whatever, I'll do it.");
    await page.click("#go");
    await page.getByText("Got it, I'll sort it out tonight.").waitFor();
    assert.equal(await page.locator("#result img").count(), 0); // shown as text, not HTML

    openai.reply = answer({
      likely_meaning: "She means exactly what she says.",
      tone: "Neutral",
      confidence: "high",
      clues: [],
      other_readings: [],
      reply: "Sounds good!",
      ask: "Anything else?",
      heads_up: "",
    });
    await page.getByText("Decode her text").click();
    await page.fill("#message", "Pick up milk please");
    await page.click("#go");
    await page.getByText("She means exactly what she says.").waitFor();
    await page.getByText("Write my own reply").click();
    assert.equal(await page.inputValue("#hers"), "Pick up milk please");

    // An answer that arrives after switching modes is dropped.
    let release;
    openai.reply = async (send) => {
      await new Promise((r) => (release = r));
      answer({ rewrite: "LATE", shorter: "", stings: [], heads_up: "" })(send);
    };
    await page.click("#go");
    while (!release) await page.waitForTimeout(20);
    await page.getByText("Decode her text").click();
    release();
    await page.waitForTimeout(200);
    await page.getByText("Soften my text").click();
    assert.doesNotMatch(await text("#result"), /LATE/);

    openai.status = { code: 429, body: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "x" } } };
    await page.click("#go");
    await page.locator("#error a").waitFor();
    assert.equal(await page.inputValue("#draft"), "Whatever, I'll do it.");

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("button", { name: "Continue with ChatGPT as sam@example.com" }).waitFor();
    await fits(page);
    assert.deepEqual(problems, []);
  } finally {
    await app.close();
    openai.close();
  }
});

test("website: copies the prompt and opens ChatGPT", async () => {
  const server = await preview({ preview: { port: 0, host: "localhost" }, logLevel: "error" });
  try {
    const { page, context, problems } = await openPage(server.resolvedUrls.local[0]);
    assert.equal(await page.locator("#account").isVisible(), false);
    await page.click("#go");
    assert.match(await page.innerText("#error"), /first/);
    await page.fill("#draft", "Whatever, I'll do it.");
    const opened = context.waitForEvent("page");
    await page.click("#go");
    assert.match((await opened).url(), /^https:\/\/chatgpt\.com/);
    await page.bringToFront();
    const prompt = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(prompt, /Whatever, I'll do it\./);
    assert.match(await page.innerText("#note"), /Copied/);
    await page.click("#install summary");
    await page.click("#copy-command");
    const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      `npx "https://irishfan3124.github.io/wife-decoder/app.tgz?v=${version}"`,
    );
    await shot(page, "website");
    await fits(page);
    assert.deepEqual(problems, []);
  } finally {
    await server.close();
  }
});
