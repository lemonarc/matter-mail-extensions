#!/usr/bin/env node
// Matter Mail plugin for Claude Code: passes Claude's MCP messages (newline-delimited JSON-RPC on stdin/stdout) to
// Matter Mail's server on this Mac (Streamable HTTP at http://127.0.0.1:<port>/mcp). No dependencies; nothing is
// logged except errors, and never a message's content.
"use strict";

const readline = require("node:readline");

const key = (process.env.MATTER_MAIL_KEY || "").trim();
const port = Number.parseInt(process.env.MATTER_MAIL_PORT || "47831", 10) || 47831;
const endpoint = `http://127.0.0.1:${port}/mcp`;
let protocolVersion = null;

function write(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function errorFor(id, message) {
  return { jsonrpc: "2.0", id: id === undefined ? null : id, error: { code: -32000, message } };
}

function idsOf(message) {
  const list = Array.isArray(message) ? message : [message];
  return list.filter((m) => m && typeof m === "object" && "id" in m && m.method).map((m) => m.id);
}

async function forward(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  const ids = idsOf(message);
  const fail = (text) => ids.forEach((id) => write(errorFor(id, text)));
  if (!key) {
    fail("Add your Matter Mail key: run claude plugin configure matter-mail (Matter Mail ▸ Settings ▸ Integrations ▸ AI assistants ▸ Claude Code).");
    return;
  }
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: `Bearer ${key}`,
  };
  if (protocolVersion) headers["MCP-Protocol-Version"] = protocolVersion;
  let response;
  try {
    response = await fetch(endpoint, { method: "POST", headers, body: line });
  } catch {
    fail("Matter Mail isn't answering. Open Matter Mail and turn on AI assistants in Settings ▸ Integrations.");
    return;
  }
  if (response.status === 401) {
    fail("Matter Mail didn't accept the key. In Matter Mail ▸ Settings ▸ Integrations, choose Claude Code again and set the new key with claude plugin configure matter-mail.");
    return;
  }
  if (response.status === 202 || response.status === 204) return;
  const text = await response.text();
  if (!response.ok) {
    // Pass on Matter Mail's own JSON-RPC error (for example an unsupported protocol version) so Claude can react to it.
    try {
      const reply = JSON.parse(text);
      if (reply && reply.error && ids.length) {
        ids.forEach((id) => write({ jsonrpc: "2.0", id, error: reply.error }));
        return;
      }
    } catch {}
    fail(`Matter Mail answered ${response.status}.`);
    return;
  }
  if (!text.trim()) return;
  try {
    const reply = JSON.parse(text);
    const replies = Array.isArray(reply) ? reply : [reply];
    for (const r of replies) {
      const version = r && r.result && r.result.protocolVersion;
      if (version) protocolVersion = version;
    }
    write(reply);
  } catch {
    fail("Matter Mail sent a reply this plugin couldn't read.");
  }
}

// Answer in order: Claude matches replies by id, but keeping order makes logs and errors easier to follow.
let queue = Promise.resolve();
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  if (!line.trim()) return;
  queue = queue.then(() => forward(line)).catch((error) => {
    process.stderr.write(`Matter Mail plugin: ${error && error.message ? error.message : error}\n`);
  });
});
input.on("close", () => {
  queue.finally(() => process.exit(0));
});
