# Matter Mail extensions

![Matter Mail for Claude: a Claude Code briefing on a Matter, over the Matter Mail Mac app](plugins/matter-mail/assets/banner.webp)

Extensions for [Matter Mail](https://mattermail.app), the email app for iPhone, iPad, Mac, Apple Watch and Android, made by Lemon Arc.

This repository is a Claude Code plugin marketplace. It holds one plugin so far (connect Matter Mail to Claude Code first, from Matter Mail ▸ Settings ▸ Integrations ▸ AI assistants):

- [`matter-mail`](plugins/matter-mail): skills to triage your inbox, draft replies and get briefed on a Matter, through Matter Mail.

```sh
claude plugin marketplace add lemonarc/matter-mail-extensions
claude plugin install matter-mail@matter-mail
```

## ChatGPT and Codex

[`openai/matter-mail`](openai/matter-mail) is the same plugin for the ChatGPT desktop app and Codex, with Matter Mail's tools built in: the first time, Matter Mail asks you to allow the connection. It needs a version of Matter Mail that can answer that request, which isn't out yet; see [openai/README.md](openai/README.md).

MIT licensed.
