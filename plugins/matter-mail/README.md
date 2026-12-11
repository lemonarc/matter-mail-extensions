# Matter Mail for Claude

![Matter Mail for Claude: a Claude Code briefing on a Matter, over the Matter Mail Mac app](assets/banner.webp)

Use your [Matter Mail](https://mattermail.app) mail from Claude Code: read and search your inbox, get briefed on your matters, triage what's waiting, and draft replies. Nothing is sent without you: every send opens in Matter Mail and waits for you to click Send.

## What you need

- Matter Mail for Mac, with **Settings ▸ Integrations ▸ AI assistants** switched on.
- Matter Mail connected to Claude Code: in the same place, choose **Connect…** next to Claude Code and run the command it copies. Matter Mail makes a key for Claude Code and puts it in that command.
- To draft, send, archive or trash: **Allow drafting and sending** switched on in the same place.

## Install

```sh
claude plugin marketplace add lemonarc/matter-mail-extensions
claude plugin install matter-mail@matter-mail
```

The plugin adds the skills below. The connection itself comes from Matter Mail, so there is nothing to set up in the plugin.

## Skills

- `/matter-mail:inbox-triage [account | unread]`: sorts the inbox into needs a reply, to read, and can go, then archives only what you agree to.
- `/matter-mail:reply-drafts [who or what]`: reads the thread and saves a threaded draft for you to check; sends only when you ask, and only after you approve it in Matter Mail.
- `/matter-mail:matter-briefing [matter]`: where a matter stands, what's waiting on you and on others, and the next step.

Claude also picks these up on its own when you ask things like "what needs a reply?" or "where are we with the flat move?".

## Tools

The skills use the tools of the MCP server built into Matter Mail. Read tools: `list_inbox`, `search_mail`, `get_thread`, `list_matters`, `get_matter`. With drafting and sending allowed: `create_draft`, `list_drafts`, `update_draft`, `delete_draft`, `send_email` (always asks you in the app), `archive_thread`, `trash_thread`, `move_to_inbox`.

## What it runs, sends and fetches

- It runs nothing: it is three skills (instructions for Claude) and this README.
- Claude reaches your mail only through the connection you add from Matter Mail, which talks to Matter Mail on your own Mac (127.0.0.1) with the key Matter Mail made for Claude Code.
- Mail Claude reads is sent to Anthropic as part of your conversation, like anything else you show Claude.
- Lemon Arc receives nothing from the plugin.

## Help

[mattermail.app](https://mattermail.app) · [Privacy](https://mattermail.app/privacy) · hello@mattermail.app

## License

MIT, see [LICENSE](LICENSE).
