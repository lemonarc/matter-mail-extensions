# What the Mac app needs for the OpenAI plugin

The plugin in `openai/matter-mail` runs a small bridge (`server/bridge.js`) that ChatGPT and Codex start on the user's
Mac. The bridge talks to Matter Mail's existing local server (`http://127.0.0.1:47831/mcp`) with a bearer key, exactly
like the assistants in the Connect panel. The new part is how it gets that key: **the user allows the connection in
Matter Mail**, and Matter Mail hands the key to the bridge. Nobody copies or pastes a key.

Why this and not the others:

| Option | Problem |
| --- | --- |
| Environment variable (`MATTER_MAIL_KEY`) | ChatGPT doesn't ask for settings when installing a plugin, and desktop apps don't read shell profiles. Kept only as an override for power users. |
| A key file Matter Mail writes | The app is sandboxed: it can't write to `~/.config`, and if the bridge reads the app's container macOS shows the "access data from other apps" prompt for ChatGPT. |
| Keychain item the bridge reads | Same sandbox and prompt problems, plus a Keychain access dialog naming `node`. |
| **Connection request + Allow (chosen)** | One click in Matter Mail, the same moment as "Allow" anywhere else on a Mac. Works the same for ChatGPT, Codex and (later) the Claude plugin. |

The bridge is done and tested against a stand-in server (`openai/test/`). The app work below is what's left.

## 1. Connection requests: `POST /pair` and `GET /pair/<request>`

Two routes beside `/mcp` on the same listener. Neither takes a bearer key.

### `POST /pair`

The bridge sends:

```json
{
  "client": { "name": "codex-mcp-client", "title": "Codex", "version": "1.2.3" },
  "plugin": { "name": "matter-mail", "version": "1.0.0" }
}
```

`client` is the assistant's MCP `clientInfo`, as it described itself; the app can't verify it.

Matter Mail answers `202`:

```json
{ "request": "<32 random bytes, base64url>", "code": "4821", "expiresIn": 120 }
```

and shows the request (below).

Refuse when:

| Case | Answer |
| --- | --- |
| Came through a tunnel or another device (`MCPRequestOrigin.remote`) | `404` (don't advertise pairing off this Mac) |
| Any `Origin` header at all (browsers always send one on POST; assistants don't) | `403` |
| `Content-Type` isn't `application/json` (stops plain HTML form posts) | `415` |
| Body over 4 KB, or not the shape above | `400` |
| A request is already on screen or waiting | `429` |
| Three Don't Allows in the last 10 minutes | `429` for 10 minutes |

Clean `title` and `name` before showing them: strip control and bidi characters, cap at 60 characters, and fall back to
"An AI assistant".

Never send CORS headers on these routes, so a web page can't read the answers even if it reaches the port.

### `GET /pair/<request>`

The bridge polls this about once a second.

| State | Answer |
| --- | --- |
| Waiting | `200 {"status":"pending"}` |
| Allowed | `200 {"status":"approved","key":"<token>"}`, **once**: then forget the request, so the key can't be fetched twice |
| Don't Allow | `200 {"status":"denied"}`, then forget it |
| Unknown or past `expiresIn` | `404` |

Same remote and `Origin` refusals as `POST`.

### What the user sees

Bring Matter Mail forward (or bounce the Dock icon and post a notification if it's in the background) with:

> **Connect Codex to Matter Mail?**
> Codex on this Mac is asking to read your mail and matters through Matter Mail. It can draft, send (you approve each one) and archive only if "Allow drafting and sending" is on.
> Code: **4821**. If Codex shows a code, check it matches.
>
> [Don't Allow] [Allow]

- The name comes from the assistant, so say "Codex on this Mac is asking", never "Codex is verified".
- Show one request at a time.
- Closing the window counts as Don't Allow.

On **Allow**:

- `MCPConnectionStore.add(kind:token:)` with `MCPTokenStore.generateToken()`.
- Pick the kind from `client.name` or `client.title`:
  - contains "codex" → `.codex`
  - "chatgpt" or "openai" → a new `.chatGPT` kind
  - "claude" → `.claudeCode`
  - anything else → `.other`
- Keep the cleaned title as the connection's label (a new optional `label` on `MCPConnection`), so Settings can say "Codex (connected 11 Dec)".
- Pairing connections are local-only (`allowsRemote` stays false).

**Remove** in Settings ▸ Integrations ▸ AI assistants works as it does today. The bridge's next request gets `401`, so it forgets the key and offers `connect_matter_mail` again. Nothing else is needed for revoking.

If AI assistants is switched off, the server isn't listening at all. The bridge then says to open Matter Mail and switch it on. That's fine: don't add a way to turn the server on from outside.

## 2. Tool annotations OpenAI checks

OpenAI's guidelines want `readOnlyHint`, `destructiveHint` and `openWorldHint` set explicitly (true or false) on every tool. Today only `readOnlyHint`, and sometimes `destructiveHint`, are set (`MCPTools` in `MCPServerCore.swift`). Proposed values:

| Tool | readOnly | destructive | openWorld |
| --- | --- | --- | --- |
| list_inbox, search_mail, get_thread, list_matters, get_matter, list_drafts | true | false | false |
| create_draft | false | false | false |
| update_draft (replaces the draft) | false | true | false |
| delete_draft | false | true | false |
| send_email | false | true | true |
| archive_thread, move_to_inbox | false | false | false |
| trash_thread | false | true | false |

Also in `initialize`, advertise `"tools": { "listChanged": true }`, since the list changes with "Allow drafting and sending". The bridge already adds this for its own clients.

## 3. Elsewhere

- **Settings ▸ Integrations ▸ Connect panel:** once the plugin is published, add ChatGPT: "Install Matter Mail from the Plugins directory in the ChatGPT desktop app, then choose Allow when Matter Mail asks." The Codex entry can say the same as an alternative to `config.toml`.
- **Site:** `https://mattermail.app/support` doesn't exist, and OpenAI requires a support URL for MCP review (the plugin points there now). Also add a ChatGPT section to `/mcp` once listed.
- **Tests (MCPServerTests):**
  - remote requests get 404, and requests with an `Origin` get 403
  - a non-JSON content type gets 415
  - only one request can be waiting
  - the key is handed over once
  - expiry gives 404
  - Don't Allow gives `denied`, and the rate limit kicks in after three
  - a pairing connection's key works on `/mcp` and stops working after Remove

## 4. Done: the bridge as a signed binary

Built from `bridge/main.swift` by `bridge/build.sh`; the 11 tests pass against it. The notes below were the plan.

The plugin currently needs Node.js 18+. `server/start.sh` finds it in the usual places (Homebrew, nvm, Volta and so on), because apps opened from the Dock get a short `PATH`. Most Codex users have Node, but most ChatGPT users won't.

Before submitting to OpenAI, port `bridge.js` to a small Swift command-line tool:

- about 300 lines, Foundation only
- universal binary
- signed with the Lemon Arc Developer ID and notarized
- point `mcp.json` at `./server/matter-mail-bridge`

`openai/test/bridge.test.mjs` tests the bridge over stdio, so it can run unchanged against the binary.
