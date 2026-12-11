#!/usr/bin/env node
// Matter Mail plugin: passes the assistant's MCP messages (newline-delimited JSON-RPC on stdin/stdout) to Matter Mail's
// server on this Mac (Streamable HTTP at http://127.0.0.1:<port>/mcp).
//
// The first time, there is no key: the bridge offers one tool, connect_matter_mail, which asks Matter Mail for a
// connection. Matter Mail shows the request on screen; when the user chooses Allow it hands this bridge its own key,
// which is kept in a file only this user can read. If Matter Mail later forgets the connection (removed in Settings),
// the bridge drops the key and offers connect_matter_mail again.
//
// No dependencies. Nothing is logged except errors, and never a message's content or a key.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

const VERSION = "1.0.0";
const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const CONNECT_TOOL = "connect_matter_mail";
const port = Number.parseInt(process.env.MATTER_MAIL_PORT || "47831", 10) || 47831;
const base = `http://127.0.0.1:${port}`;
const envKey = (process.env.MATTER_MAIL_KEY || "").trim();
// How long one connect_matter_mail call waits for the user to answer in Matter Mail before it returns.
const waitMs = Number.parseInt(process.env.MATTER_MAIL_CONNECT_WAIT_MS || "45000", 10) || 45000;
const pollMs = Number.parseInt(process.env.MATTER_MAIL_POLL_MS || "1000", 10) || 1000;

const TEXT = {
  notOpen:
    "Matter Mail isn't answering. Open Matter Mail on this Mac and check that AI assistants is switched on in Settings ▸ Integrations, then try again.",
  tooOld: "This version of Matter Mail can't connect assistants this way yet. Update Matter Mail, then try again.",
  busy: "Matter Mail is already asking about another connection. Answer that one in Matter Mail first, then try again.",
  denied: "You chose Don't Allow in Matter Mail, so it isn't connected. Ask again whenever you like.",
  expired: "The request in Matter Mail timed out before anyone answered it. Call connect_matter_mail to ask again.",
  notConnected:
    "Matter Mail isn't connected to this assistant yet. Call connect_matter_mail; Matter Mail will ask the user to allow it.",
  forgotten:
    "Matter Mail no longer has this connection (it was removed in Matter Mail's settings). Call connect_matter_mail to connect again.",
  envKeyRefused:
    "Matter Mail didn't accept the key in MATTER_MAIL_KEY. Remove that setting to connect with connect_matter_mail instead.",
  unreadable: "Matter Mail sent a reply this plugin couldn't read.",
};

let clientInfo = null;
let protocolVersion = null;
let key = envKey || null;
let keyFromEnv = Boolean(envKey);
let pairing = null;
let offeredConnectTool = false;

// ---- Output -----------------------------------------------------------------------------------------------------

function write(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function reply(id, result) {
  write({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  write({ jsonrpc: "2.0", id: id === undefined ? null : id, error: { code, message } });
}

function toolText(id, text, isError = false) {
  reply(id, { content: [{ type: "text", text }], isError });
}

function toolsChanged() {
  write({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
}

// ---- Key file ---------------------------------------------------------------------------------------------------

function keyFile() {
  if (process.env.MATTER_MAIL_KEY_FILE) return process.env.MATTER_MAIL_KEY_FILE;
  const dir = process.env.PLUGIN_DATA
    ? process.env.PLUGIN_DATA
    : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "matter-mail");
  return path.join(dir, "assistant-keys.json");
}

function clientSlug() {
  const name = (clientInfo && (clientInfo.name || clientInfo.title)) || "assistant";
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "assistant";
}

function readKeys() {
  try {
    const data = JSON.parse(fs.readFileSync(keyFile(), "utf8"));
    return data && typeof data === "object" && data.connections && typeof data.connections === "object"
      ? data
      : { version: 1, connections: {} };
  } catch {
    return { version: 1, connections: {} };
  }
}

function writeKeys(data) {
  const file = keyFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(temp, file);
}

function loadKey() {
  if (keyFromEnv) return;
  const saved = readKeys().connections[clientSlug()];
  key = saved && typeof saved.key === "string" && saved.key.trim() ? saved.key.trim() : null;
}

function saveKey(newKey) {
  key = newKey;
  keyFromEnv = false;
  try {
    const data = readKeys();
    data.connections[clientSlug()] = { key: newKey, savedAt: new Date().toISOString() };
    writeKeys(data);
  } catch (error) {
    process.stderr.write(`Matter Mail plugin: couldn't save the connection (${error.message}); it lasts until the assistant restarts.\n`);
  }
}

function forgetKey() {
  key = null;
  if (keyFromEnv) return;
  try {
    const data = readKeys();
    delete data.connections[clientSlug()];
    writeKeys(data);
  } catch {}
}

// ---- Matter Mail's server ---------------------------------------------------------------------------------------

/// POSTs one JSON-RPC message (as text) to /mcp. Returns { kind: "ok" | "accepted" | "unreachable" | "unauthorized" | "error", ... }.
async function post(body) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: `Bearer ${key}`,
  };
  if (protocolVersion) headers["MCP-Protocol-Version"] = protocolVersion;
  let response;
  try {
    response = await fetch(`${base}/mcp`, { method: "POST", headers, body });
  } catch {
    return { kind: "unreachable" };
  }
  if (response.status === 401) return { kind: "unauthorized" };
  if (response.status === 202 || response.status === 204) return { kind: "accepted" };
  const text = await response.text().catch(() => "");
  let json = null;
  try {
    json = text.trim() ? JSON.parse(text) : null;
  } catch {}
  if (!response.ok) return { kind: "error", status: response.status, json };
  return { kind: "ok", json };
}

async function pairingRequest(method, pathname, body) {
  try {
    const response = await fetch(`${base}${pathname}`, {
      method,
      headers: body ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try {
      json = await response.json();
    } catch {}
    return { status: response.status, json };
  } catch {
    return { status: 0, json: null };
  }
}

// ---- Connecting -------------------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/// Asks Matter Mail for a connection. Resolves to a pairing whose `settled` promise ends approved, denied or expired.
async function startPairing() {
  const started = await pairingRequest("POST", "/pair", {
    client: {
      name: (clientInfo && clientInfo.name) || "assistant",
      title: (clientInfo && (clientInfo.title || clientInfo.name)) || "An AI assistant",
      version: (clientInfo && clientInfo.version) || null,
    },
    plugin: { name: "matter-mail", version: VERSION },
  });
  if (started.status === 0) return { failed: TEXT.notOpen };
  if (started.status === 404 || started.status === 405) return { failed: TEXT.tooOld };
  if (started.status === 429) return { failed: TEXT.busy };
  if (started.status === 403 || started.status === 503) return { failed: TEXT.notOpen };
  const request = started.json && started.json.request;
  if (!(started.status === 200 || started.status === 202) || typeof request !== "string") {
    return { failed: `Matter Mail answered ${started.status} when asked to connect.` };
  }
  const expiresIn = Number(started.json.expiresIn) || 120;
  const current = {
    request,
    code: typeof started.json.code === "string" ? started.json.code : null,
    expiresAt: Date.now() + expiresIn * 1000,
    outcome: null,
  };
  current.settled = (async () => {
    while (Date.now() < current.expiresAt + 5000) {
      await sleep(pollMs);
      const polled = await pairingRequest("GET", `/pair/${encodeURIComponent(request)}`);
      const status = polled.json && polled.json.status;
      if (polled.status === 200 && status === "approved" && typeof polled.json.key === "string" && polled.json.key.trim()) {
        saveKey(polled.json.key.trim());
        toolsChanged();
        return (current.outcome = "approved");
      }
      if (polled.status === 200 && status === "denied") return (current.outcome = "denied");
      if (polled.status === 404 || polled.status === 410 || (polled.status === 200 && status === "expired")) {
        return (current.outcome = "expired");
      }
      // Pending, or Matter Mail was busy or quit for a moment: keep asking until the request runs out.
    }
    return (current.outcome = "expired");
  })();
  return current;
}

async function listRemoteToolNames() {
  const result = await post(JSON.stringify({ jsonrpc: "2.0", id: "matter-mail-plugin-check", method: "tools/list" }));
  if (result.kind !== "ok") return result;
  const tools = (result.json && result.json.result && result.json.result.tools) || [];
  return { kind: "ok", names: tools.map((tool) => tool && tool.name).filter(Boolean) };
}

function connectedText(names) {
  const list = names && names.length ? ` Its tools: ${names.join(", ")}.` : "";
  return `Matter Mail is connected.${list} If they don't show up yet, start a new conversation.`;
}

async function connect(id, params) {
  if (key) {
    const check = await listRemoteToolNames();
    if (check.kind === "ok") {
      toolsChanged();
      toolText(id, connectedText(check.names));
      return;
    }
    if (check.kind === "unreachable") {
      toolText(id, TEXT.notOpen, true);
      return;
    }
    if (check.kind === "unauthorized") {
      if (keyFromEnv) {
        toolText(id, TEXT.envKeyRefused, true);
        return;
      }
      forgetKey();
    } else {
      toolText(id, `Matter Mail answered ${check.status}.`, true);
      return;
    }
  }

  if (!pairing || pairing.outcome || Date.now() > pairing.expiresAt) {
    const started = await startPairing();
    if (started.failed) {
      pairing = null;
      toolText(id, started.failed, true);
      return;
    }
    pairing = started;
  }
  const current = pairing;
  const codeNote = current.code ? ` It shows the code ${current.code}; check it matches before choosing Allow.` : "";

  const progressToken = params && params._meta && params._meta.progressToken;
  if (progressToken !== undefined) {
    write({
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progressToken, progress: 0, message: `Matter Mail is asking you to allow this connection.${codeNote}` },
    });
  }

  const outcome = await Promise.race([current.settled, sleep(waitMs).then(() => null)]);
  if (outcome === "approved") {
    const check = await listRemoteToolNames();
    toolText(id, connectedText(check.kind === "ok" ? check.names : []));
  } else if (outcome === "denied") {
    toolText(id, TEXT.denied, true);
  } else if (outcome === "expired") {
    toolText(id, TEXT.expired, true);
  } else {
    toolText(
      id,
      `Matter Mail is showing a request to connect this assistant.${codeNote} Ask the user to choose Allow there, then call connect_matter_mail again to finish.`
    );
  }
}

const connectToolDefinition = {
  name: CONNECT_TOOL,
  title: "Connect Matter Mail",
  description:
    "Connect this assistant to the Matter Mail app on this Mac. Matter Mail asks the user to allow the connection; once they do, Matter Mail's mail and matter tools become available. Call it when the user wants to use Matter Mail and its other tools aren't listed, or after Matter Mail says it isn't connected.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true },
};

// ---- Message handling -------------------------------------------------------------------------------------------

function localInitialize(id, params) {
  const requested = params && params.protocolVersion;
  protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
  reply(id, {
    protocolVersion,
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: "Matter Mail", version: VERSION },
    instructions: key
      ? "Matter Mail is installed but isn't answering right now. If a tool says so, ask the user to open Matter Mail."
      : TEXT.notConnected,
  });
}

function offerConnectTool(id) {
  offeredConnectTool = true;
  reply(id, { tools: [connectToolDefinition] });
}

/// Writes a forwarded reply, passing on Matter Mail's own JSON-RPC errors (for example an unsupported protocol version).
function relay(id, result, isInitialize) {
  if (result.kind === "accepted") return;
  if (result.kind === "error") {
    if (result.json && result.json.error && id !== undefined) {
      write({ jsonrpc: "2.0", id, error: result.json.error });
    } else if (id !== undefined) {
      replyError(id, -32000, `Matter Mail answered ${result.status}.`);
    }
    return;
  }
  if (!result.json) {
    if (id !== undefined) replyError(id, -32000, TEXT.unreadable);
    return;
  }
  const replies = Array.isArray(result.json) ? result.json : [result.json];
  for (const r of replies) {
    const value = r && r.result;
    if (value && value.protocolVersion) protocolVersion = value.protocolVersion;
    if (isInitialize && value && value.capabilities) {
      // The bridge itself may change the tool list (when the connection is removed), so say it can.
      value.capabilities.tools = Object.assign({}, value.capabilities.tools, { listChanged: true });
    }
  }
  write(result.json);
}

async function handle(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    replyError(null, -32600, "Invalid Request");
    return;
  }
  const { id, method, params } = message;
  const isRequest = id !== undefined && typeof method === "string";
  const isNotification = id === undefined && typeof method === "string";

  if (method === "initialize") {
    clientInfo = (params && params.clientInfo) || null;
    loadKey();
    if (key) {
      const result = await post(JSON.stringify(message));
      if (result.kind === "unauthorized" && !keyFromEnv) forgetKey();
      if (result.kind !== "unreachable" && result.kind !== "unauthorized") {
        relay(id, result, true);
        return;
      }
    }
    localInitialize(id, params);
    return;
  }

  if (isNotification) {
    if (key) await post(JSON.stringify(message));
    return;
  }
  if (!isRequest) {
    // A reply from the assistant to a request the server made: Matter Mail makes none, so there's nothing to pass on.
    if (key && (message.result !== undefined || message.error !== undefined)) await post(JSON.stringify(message));
    return;
  }

  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/call" && params && params.name === CONNECT_TOOL) {
    await connect(id, params);
    return;
  }

  if (!key) {
    answerUnconnected(id, method, TEXT.notConnected);
    return;
  }

  const result = await post(JSON.stringify(message));
  if (result.kind === "unreachable") {
    answerUnconnected(id, method, TEXT.notOpen);
    return;
  }
  if (result.kind === "unauthorized") {
    if (keyFromEnv) {
      answerUnconnected(id, method, TEXT.envKeyRefused);
      return;
    }
    forgetKey();
    toolsChanged();
    answerUnconnected(id, method, TEXT.forgotten);
    return;
  }
  if (method === "tools/list" && offeredConnectTool && result.kind === "ok") offeredConnectTool = false;
  relay(id, result, false);
}

function answerUnconnected(id, method, text) {
  switch (method) {
    case "tools/list":
      offerConnectTool(id);
      return;
    case "tools/call":
      toolText(id, text, true);
      return;
    case "resources/list":
      reply(id, { resources: [] });
      return;
    case "resources/templates/list":
      reply(id, { resourceTemplates: [] });
      return;
    case "prompts/list":
      reply(id, { prompts: [] });
      return;
    default:
      replyError(id, -32000, text);
  }
}

// ---- Main loop --------------------------------------------------------------------------------------------------

// Messages are handled side by side, so a connect_matter_mail call waiting for the user doesn't hold up anything
// else; replies carry the request's id.
const inFlight = new Set();
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  if (!line.trim()) return;
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    replyError(null, -32700, "Parse error");
    return;
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  for (const message of messages) {
    const task = handle(message)
      .catch((error) => {
        process.stderr.write(`Matter Mail plugin: ${error && error.message ? error.message : error}\n`);
        if (message && message.id !== undefined && message.method) replyError(message.id, -32603, "Internal error");
      })
      .finally(() => inFlight.delete(task));
    inFlight.add(task);
  }
});
input.on("close", () => {
  Promise.allSettled([...inFlight]).finally(() => process.exit(0));
});
