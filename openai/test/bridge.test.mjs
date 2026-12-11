// Tests the plugin's bridge against a stand-in Matter Mail (fake-matter-mail.py). Run: node --test openai/test/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bridgePath = path.join(here, "..", "matter-mail", "server", "bridge.js");
const port = 47000 + Math.floor(Math.random() * 900);
const base = `http://127.0.0.1:${port}`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-bridge-"));
const keyFile = path.join(temp, "config", "assistant-keys.json");
let fake = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startFake() {
  fake = spawn("python3", ["-I", path.join(here, "fake-matter-mail.py"), String(port)], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`${base}/control`);
      return;
    } catch {
      await sleep(100);
    }
  }
  throw new Error("fake didn't start");
}

function stopFake() {
  if (fake) fake.kill();
  fake = null;
}

async function control(change) {
  await fetch(`${base}/control`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
}

function startBridge(env = {}) {
  // MATTER_MAIL_BRIDGE runs another build of the bridge (for example a compiled one) through the same tests.
  const command = process.env.MATTER_MAIL_BRIDGE ? [process.env.MATTER_MAIL_BRIDGE, []] : [process.execPath, [bridgePath]];
  const child = spawn(command[0], command[1], {
    env: {
      PATH: process.env.PATH,
      HOME: temp,
      MATTER_MAIL_PORT: String(port),
      MATTER_MAIL_KEY_FILE: keyFile,
      MATTER_MAIL_CONNECT_WAIT_MS: "2500",
      MATTER_MAIL_POLL_MS: "100",
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const messages = [];
  const waiters = [];
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    messages.push(message);
    for (const w of [...waiters]) if (w.match(message)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(message);
    }
  });
  let nextId = 1;
  const bridge = {
    child,
    messages,
    waitFor(match, ms = 8000) {
      const found = messages.find(match);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const w = { match, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error("timed out waiting for a message")), ms);
      });
    },
    send(message) {
      child.stdin.write(JSON.stringify(message) + "\n");
    },
    request(method, params) {
      const id = nextId++;
      bridge.send({ jsonrpc: "2.0", id, method, params });
      return bridge.waitFor((m) => m.id === id);
    },
    async initialize() {
      const r = await bridge.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "codex-mcp-client", title: "Codex", version: "1.0" },
      });
      bridge.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      return r;
    },
    toolsChangedCount() {
      return messages.filter((m) => m.method === "notifications/tools/list_changed").length;
    },
    stop() {
      child.stdin.end();
      return new Promise((resolve) => child.on("exit", resolve));
    },
  };
  return bridge;
}

const text = (r) => r.result.content.map((c) => c.text).join("\n");
const names = (r) => r.result.tools.map((t) => t.name);

after(() => {
  stopFake();
  fs.rmSync(temp, { recursive: true, force: true });
});

test("Matter Mail not running: the bridge still starts and offers only connect_matter_mail", async () => {
  const b = startBridge();
  const init = await b.initialize();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.capabilities.tools.listChanged, true);
  assert.deepEqual(names(await b.request("tools/list")), ["connect_matter_mail"]);
  const call = await b.request("tools/call", { name: "list_inbox", arguments: {} });
  assert.equal(call.result.isError, true);
  assert.match(text(call), /isn't connected/);
  const connect = await b.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  assert.equal(connect.result.isError, true);
  assert.match(text(connect), /isn't answering/);
  assert.deepEqual(await b.request("ping"), { jsonrpc: "2.0", id: 5, result: {} });
  await b.stop();
});

test("connecting: the user allows it, the key is saved for this user only, and the real tools appear", async () => {
  await startFake();
  await control({ mode: "approve", delay: 0.3 });
  const b = startBridge();
  await b.initialize();
  assert.deepEqual(names(await b.request("tools/list")), ["connect_matter_mail"]);
  const connect = await b.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  assert.equal(connect.result.isError, false);
  assert.match(text(connect), /Matter Mail is connected\. Its tools: list_inbox, get_thread\./);
  assert.ok(b.toolsChangedCount() >= 1);
  const saved = JSON.parse(fs.readFileSync(keyFile, "utf8"));
  assert.ok(saved.connections["codex-mcp-client"].key.length > 20);
  assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
  assert.deepEqual(names(await b.request("tools/list")), ["list_inbox", "get_thread"]);
  assert.equal(text(await b.request("tools/call", { name: "list_inbox", arguments: {} })), "called list_inbox");
  const log = await (await fetch(`${base}/control`)).json();
  const pair = log.log.find((e) => e.pair).pair;
  assert.equal(pair.client.title, "Codex");
  assert.equal(pair.plugin.name, "matter-mail");
  await b.stop();
});

test("a later start uses the saved key and passes initialize through to Matter Mail", async () => {
  const b = startBridge();
  const init = await b.initialize();
  assert.equal(init.result.serverInfo.version, "fake");
  assert.equal(init.result.capabilities.tools.listChanged, true);
  assert.deepEqual(names(await b.request("tools/list")), ["list_inbox", "get_thread"]);
  await b.stop();
});

test("removed in Matter Mail's settings: the bridge forgets the key and offers connect_matter_mail again", async () => {
  await control({ revoke: true });
  const b = startBridge();
  await b.initialize(); // 401 at initialize: answered by the bridge
  assert.deepEqual(names(await b.request("tools/list")), ["connect_matter_mail"]);
  assert.equal(JSON.parse(fs.readFileSync(keyFile, "utf8")).connections["codex-mcp-client"], undefined);
  await b.stop();
});

test("revoked mid-session: the next call says so and the tool list changes", async () => {
  await control({ mode: "approve", delay: 0 });
  const b = startBridge();
  await b.initialize();
  await b.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  const before = b.toolsChangedCount();
  await control({ revoke: true });
  const call = await b.request("tools/call", { name: "list_inbox", arguments: {} });
  assert.equal(call.result.isError, true);
  assert.match(text(call), /no longer has this connection/);
  assert.ok(b.toolsChangedCount() > before);
  assert.deepEqual(names(await b.request("tools/list")), ["connect_matter_mail"]);
  await b.stop();
});

test("the user chooses Don't Allow", async () => {
  await control({ mode: "deny", delay: 0.2, clear: true });
  const b = startBridge();
  await b.initialize();
  const connect = await b.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  assert.equal(connect.result.isError, true);
  assert.match(text(connect), /Don't Allow/);
  await b.stop();
});

test("a slow answer: the call returns with the code, other requests aren't held up, and the tools arrive later", async () => {
  await control({ mode: "approve", delay: 4, clear: true });
  const b = startBridge();
  await b.initialize();
  const pending = b.request("tools/call", { name: "connect_matter_mail", arguments: {}, _meta: { progressToken: "p1" } });
  const progress = await b.waitFor((m) => m.method === "notifications/progress");
  assert.match(progress.params.message, /code \d{4}/);
  const ping = await b.request("ping");
  assert.deepEqual(ping.result, {});
  const first = await pending;
  assert.equal(first.result.isError, false);
  assert.match(text(first), /choose Allow there, then call connect_matter_mail again/);
  assert.match(text(first), /code \d{4}/);
  await b.waitFor((m) => m.method === "notifications/tools/list_changed", 6000);
  const second = await b.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  assert.match(text(second), /Matter Mail is connected/);
  await b.stop();
});

test("another assistant is already waiting for an answer", async () => {
  await control({ revoke: true, mode: "never", clear: true });
  fs.rmSync(keyFile, { force: true });
  const first = startBridge({ MATTER_MAIL_CONNECT_WAIT_MS: "300" });
  await first.initialize();
  await first.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  const second = startBridge();
  await second.initialize();
  const busy = await second.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  assert.equal(busy.result.isError, true);
  assert.match(text(busy), /already asking/);
  await first.stop();
  await second.stop();
});

test("a Matter Mail without connection requests says to update", async () => {
  await control({ mode: "old", clear: true });
  const b = startBridge();
  await b.initialize();
  const connect = await b.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  assert.match(text(connect), /Update Matter Mail/);
  await b.stop();
});

test("a wrong MATTER_MAIL_KEY is reported and never written to the key file", async () => {
  await control({ mode: "approve", clear: true });
  const b = startBridge({ MATTER_MAIL_KEY: "not-a-key" });
  await b.initialize();
  const call = await b.request("tools/call", { name: "list_inbox", arguments: {} });
  assert.match(text(call), /MATTER_MAIL_KEY/);
  const connect = await b.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  assert.match(text(connect), /MATTER_MAIL_KEY/);
  assert.ok(!fs.existsSync(keyFile) || !fs.readFileSync(keyFile, "utf8").includes("not-a-key"));
  await b.stop();
});

test("Matter Mail's own JSON-RPC errors pass through (protocol fallback)", async () => {
  await control({ mode: "approve", delay: 0, clear: true });
  const b = startBridge();
  await b.initialize();
  await b.request("tools/call", { name: "connect_matter_mail", arguments: {} });
  const discover = await b.request("server/discover", {});
  assert.equal(discover.error.code, -32601);
  await b.stop();
});
