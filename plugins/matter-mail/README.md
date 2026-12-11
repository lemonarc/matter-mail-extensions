# Matter Mail for Claude

![Matter Mail for Claude: a Claude Code briefing on a Matter, over the Matter Mail Mac app](assets/banner.webp)

Use your [Matter Mail](https://mattermail.app) mail from Claude Code: read and search your inbox, get briefed on your matters, triage what's waiting, and draft replies. Nothing is sent without you: every send opens in Matter Mail and waits for you to click Send.

## What you need

- Matter Mail for Mac, with **Settings ▸ Integrations ▸ AI assistants** switched on.
- The key Matter Mail shows there for Claude Code.
- To draft, send, archive or trash: **Allow drafting and sending** switched on in the same place.
- Claude Code on the same Mac, and Node.js 18 or later (`node` on your PATH).

## Install

```sh
claude plugin marketplace add lemonarc/matter-mail-extensions
claude plugin install matter-mail@matter-mail
```

Claude Code asks for two settings when the plugin is enabled:

| Setting | What to enter |
| --- | --- |
| Matter Mail key | The key shown in Matter Mail's settings for Claude Code. It is kept in your system keychain. |
| Matter Mail port | 47831, unless you changed the port in Matter Mail's settings. |

To use Matter Mail from Claude on another device, use the steps in Matter Mail's settings instead (Claude on the web and phone, or Another computer).

Change them later with `claude plugin configure matter-mail`.

## Skills

- `/matter-mail:inbox-triage [account | unread]`: sorts the inbox into needs a reply, to read, and can go, then archives only what you agree to.
- `/matter-mail:reply-drafts [who or what]`: reads the thread and saves a threaded draft for you to check; sends only when you ask, and only after you approve it in Matter Mail.
- `/matter-mail:matter-briefing [matter]`: where a matter stands, what's waiting on you and on others, and the next step.

Claude also picks these up on its own when you ask things like "what needs a reply?" or "where are we with the flat move?".

## Tools

The plugin connects Claude to the MCP server built into Matter Mail. Read tools: `list_inbox`, `search_mail`, `get_thread`, `list_matters`, `get_matter`. With drafting and sending allowed: `create_draft`, `list_drafts`, `update_draft`, `delete_draft`, `send_email` (always asks you in the app), `archive_thread`, `trash_thread`, `move_to_inbox`.

## What it runs, sends and fetches

- It runs one small script, [`server/bridge.js`](server/bridge.js) (Node, no dependencies), which passes Claude's MCP messages to Matter Mail's server at `127.0.0.1` on your Mac, with your key as a Bearer token, and passes the answers back. It connects to nothing else, writes no files and logs only errors, never mail.
- Everything else is three skills (instructions for Claude).
- Mail Claude reads is sent to Anthropic as part of your conversation, like anything else you show Claude.
- Lemon Arc receives nothing from the plugin.

## Help

[mattermail.app](https://mattermail.app) · [Privacy](https://mattermail.app/privacy) · hello@mattermail.app

## License

MIT, see [LICENSE](LICENSE).
