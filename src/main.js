import "@fontsource/titan-one/latin-400.css";
import "@fontsource-variable/figtree/index.css";
import "./style.css";
import { chatPrompt } from "./prompts.js";

const $ = (id) => document.getElementById(id);

// The app runs in two places. On the user's own computer, a small server signs in
// to ChatGPT and gets answers. On the public website, it prepares a prompt to paste.
const LOCAL = location.hostname === "127.0.0.1";
const USAGE = "https://chatgpt.com/settings/usage";

const modes = {
  soften: { required: "draft", go: "Soften it", busy: "Softening…", missing: "Type or paste your text first." },
  decode: { required: "message", go: "Decode it", busy: "Decoding…", missing: "Paste her message first." },
};

// Shown before the first real result, and labelled as an example.
const examples = {
  soften: {
    rewrite: "I haven't forgotten, I promise. I'll get to it.",
    shorter: "Still on my list, promise!",
    stings: [
      { phrase: "I already told you", why: "Sounds like she wasn't listening." },
      { phrase: "Stop asking", why: "Shuts her down when she may just want to know when." },
    ],
    heads_up: "She may really be asking when it'll be done. If you know, tell her.",
    source: "I already told you I'd do it. Stop asking.",
  },
  decode: {
    likely_meaning:
      "She probably isn't happy with the plan, but doesn't want to argue about it. It reads more like stepping back than saying yes.",
    tone: "Frustrated, resigned",
    confidence: "medium",
    clues: [
      { phrase: "Fine.", reading: "One word and a full stop can signal the talk is over, not settled." },
      { phrase: "whatever you want", reading: "May mean she feels her view didn't count." },
    ],
    other_readings: ["She's busy and truly doesn't mind either way."],
    reply: "I don't want to just do what I want. What would work for you on Saturday?",
    ask: "Are you okay with it, or would you rather I stayed home?",
    heads_up: "",
    source: "Fine. Do whatever you want.",
  },
};

const state = { mode: "soften", results: {}, errors: {}, run: null };

/* ---------- ChatGPT account ---------- */

async function api(path, body) {
  let response;
  try {
    response = await fetch(`/api/${path}`, body && { method: "POST", body: JSON.stringify(body.data), signal: body.signal });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("Wife Decoder isn't running. Start it again, then reload this page.");
  }
  const value = await response.json().catch(() => ({ message: "Something went wrong. Try again." }));
  if (!response.ok) throw Object.assign(new Error(value.message), { action: value.action });
  return value;
}

const notices = {
  denied: "You didn't allow access, so nothing was connected.",
  noplan: "You're signed in, but didn't allow use of your ChatGPT plan. Continue again and allow it.",
  failed: "Sign-in didn't finish. Try again.",
};

function button(text, className, onClick) {
  const node = el("button", { type: "button", className, textContent: text });
  node.addEventListener("click", onClick);
  return node;
}

function showAccount({ account, saved }, notice = "") {
  const attempt = async (action) => {
    try {
      await action();
    } catch (error) {
      showAccount({ account, saved }, error.message);
    }
  };
  const signIn = (id) => () =>
    attempt(async () => location.assign((await api("login", { data: { account: id } })).url));
  const signOut = () =>
    attempt(async () => {
      const next = await api("logout", { data: {} });
      showAccount(next, next.revoked ? "" : "Signed out here, but ChatGPT didn't confirm it. You can disconnect the app in ChatGPT settings.");
    });
  const chatgpt = (id, label) => {
    const node = button(label, "chatgpt", signIn(id));
    node.dataset.oaiSiwcButton = "";
    return node;
  };

  const connected = account?.plan;
  const known = saved.length > 0;
  $("account").hidden = false;
  $("account").replaceChildren(
    ...(connected
      ? [
          el("p", {}, el("strong", { textContent: "Using ChatGPT plan" }), ` · ${account.email}`),
          el("a", { href: USAGE, target: "_blank", rel: "noreferrer", textContent: "Manage usage" }),
          button("Sign out", "link", signOut),
        ]
      : [
          ...(known
            ? (account ? [account] : saved).map((s) => chatgpt(s.id, `Continue with ChatGPT as ${s.email}`))
            : [chatgpt(undefined, "Continue with ChatGPT")]),
          known && button("Use another account", "link", signIn()),
          el("p", { textContent: "Uses your own ChatGPT plan. No API key needed." }),
        ].filter(Boolean)),
    ...(notice ? [el("p", { className: "notice", role: "status", textContent: notice })] : []),
  );
}

async function loadAccount() {
  const outcome = location.hash.slice(1);
  if (outcome) history.replaceState(null, "", "/");
  try {
    showAccount(await api("status"), notices[outcome]);
    if (outcome === "welcome") $("welcome").showModal();
  } catch (error) {
    state.errors[state.mode] = { message: error.message };
    render();
  }
}

/* ---------- Results ---------- */

// All text goes in as text nodes, never as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

async function copy(text, button) {
  const label = button.dataset.label ?? (button.dataset.label = button.textContent);
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Couldn't copy";
  }
  setTimeout(() => (button.textContent = label), 1600);
}

function sendable(title, text) {
  const button = el("button", { type: "button", className: "small", textContent: "Copy" });
  button.setAttribute("aria-label", `Copy: ${title}`);
  button.addEventListener("click", () => copy(text, button));
  return el("section", {}, el("h3", { textContent: title }), el("div", { className: "bubble" }, el("p", { textContent: text }), button));
}

const quotes = (title, rows, key) =>
  rows.length > 0 &&
  el(
    "section",
    {},
    el("h3", { textContent: title }),
    el("dl", {}, ...rows.flatMap((r) => [el("dt", { textContent: `“${r.phrase}”` }), el("dd", { textContent: r[key] })])),
  );

const headsUp = (text) => text.trim() && el("p", { className: "heads-up" }, el("strong", { textContent: "Heads up: " }), text);

const views = {
  soften: (r) => [
    sendable("Send this", r.rewrite),
    sendable("Or shorter", r.shorter),
    headsUp(r.heads_up),
    quotes("What could sting", r.stings, "why"),
  ],
  decode: (r) => {
    const own = el("button", { type: "button", className: "link", textContent: "Write my own reply" });
    own.addEventListener("click", () => {
      $("hers").value = r.source;
      setMode("soften");
      $("draft").focus();
    });
    return [
      el(
        "section",
        {},
        el("h3", { textContent: "What it likely means" }),
        el("p", { className: "meaning", textContent: r.likely_meaning }),
        el("p", { className: "tone" }, el("strong", { textContent: r.tone }), ` · ${r.confidence} confidence`),
      ),
      headsUp(r.heads_up),
      quotes("Clues in the wording", r.clues, "reading"),
      r.other_readings.length > 0 &&
        el(
          "section",
          {},
          el("h3", { textContent: "It could also mean" }),
          el("ul", {}, ...r.other_readings.map((t) => el("li", { textContent: t }))),
        ),
      sendable("You could reply", r.reply),
      sendable("Or just ask her", r.ask),
      own,
    ];
  },
};

function render() {
  const { mode } = state;
  const busy = Boolean(state.run);
  const error = state.errors[mode];
  const result = state.results[mode] ?? examples[mode];

  $("go").textContent = !LOCAL ? "Copy and open ChatGPT" : busy ? modes[mode].busy : modes[mode].go;
  $("go").disabled = busy;
  $("ring").classList.toggle("spin", busy);
  $("error").replaceChildren(
    error?.message ?? "",
    ...(error?.action === "usage" ? [" ", el("a", { href: USAGE, target: "_blank", rel: "noreferrer", textContent: "Manage usage" })] : []),
  );
  $("error").hidden = !error;

  const isExample = !state.results[mode];
  $("result").classList.toggle("stale", busy);
  $("result").setAttribute("aria-busy", String(busy));
  $("result").replaceChildren(
    ...[
      isExample && el("p", { className: "example" }, el("strong", { textContent: "Example" }), ` for “${result.source}”`),
      ...views[mode](result),
    ].filter(Boolean),
  );
}

/* ---------- Form ---------- */

function fields() {
  return Object.fromEntries(new FormData($("form")));
}

function setMode(mode) {
  state.run?.abort();
  state.run = null;
  state.mode = mode;
  for (const name of Object.keys(modes)) {
    $(`${name}-fields`).hidden = name !== mode;
    $(`mode-${name}`).checked = name === mode;
  }
  render();
}

function ready() {
  const { required, missing } = modes[state.mode];
  if ($(required).value.trim()) return true;
  state.errors[state.mode] = { message: missing };
  render();
  $(required).focus();
  return false;
}

$("form").addEventListener("change", (e) => {
  if (e.target.name === "mode") setMode(e.target.value);
});

$("form").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $("form").requestSubmit();
});

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (state.run || !ready()) return;
  if (!LOCAL) return openChatGPT();

  const { mode } = state;
  const run = new AbortController();
  const input = fields();
  state.run = run;
  delete state.errors[mode];
  render();
  try {
    const result = await api("translate", { data: { mode, fields: input }, signal: run.signal });
    if (state.run !== run) return;
    state.results[mode] = { ...result, source: input.message };
  } catch (error) {
    if (state.run !== run) return; // cancelled by switching modes or clearing
    state.errors[mode] = error;
    if (error.action === "signin") loadAccount();
  }
  state.run = null;
  render();
  if (!state.errors[mode]) $("result").scrollIntoView({ block: "nearest" });
});

/* ---------- Paste into a chat instead ---------- */

async function openChatGPT() {
  const { mode } = state;
  try {
    await navigator.clipboard.writeText(chatPrompt(mode, fields()));
  } catch {
    state.errors[mode] = { message: "Your browser blocked copying. Allow clipboard access, then try again." };
    return render();
  }
  delete state.errors[mode];
  render();
  $("note").textContent = "Copied. Paste it into the ChatGPT message box and send.";
  window.open("https://chatgpt.com/", "_blank", "noopener");
}

$("copy-prompt").addEventListener("click", (e) => {
  if (!ready()) return;
  delete state.errors[state.mode];
  render();
  copy(chatPrompt(state.mode, fields()), e.currentTarget);
});

$("copy-command").addEventListener("click", (e) => copy($("command").textContent, e.currentTarget));

$("clear").addEventListener("click", () => {
  for (const box of $(`${state.mode}-fields`).querySelectorAll("textarea")) box.value = "";
  delete state.results[state.mode];
  delete state.errors[state.mode];
  setMode(state.mode);
  $(modes[state.mode].required).focus();
});

$("note").textContent = LOCAL
  ? "“Copy as a prompt” gives you text to paste into any AI chat."
  : "This copies your message with instructions. Paste it into ChatGPT to get your answer.";
$("install").hidden = LOCAL;
$("copy-prompt").hidden = !LOCAL;
setMode("soften");
if (LOCAL) loadAccount();
