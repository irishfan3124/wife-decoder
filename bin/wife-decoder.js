#!/usr/bin/env node
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { startServer } from "../server/index.js";

const PORT = 4827;
const dataDir =
  process.platform === "win32"
    ? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "wife-decoder")
    : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "wife-decoder");

function open(url) {
  if (process.argv.includes("--no-open")) return;
  const [command, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

async function start() {
  try {
    return await startServer({ port: PORT, dataDir });
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
  }
  // Already running? Use that one. Otherwise something else has the port, so take a free one.
  const url = `http://127.0.0.1:${PORT}`;
  const status = await fetch(`${url}/api/status`, { signal: AbortSignal.timeout(2000) })
    .then((r) => r.json())
    .catch(() => null);
  if (status?.app === "wife-decoder") {
    console.log(`Wife Decoder is already running at ${url}`);
    open(url);
    return null;
  }
  return startServer({ dataDir });
}

const server = await start();
if (server) {
  console.log(`Wife Decoder is running at ${server.origin}\nKeep this window open while you use it. Press Ctrl+C to stop.`);
  open(server.origin);
}
