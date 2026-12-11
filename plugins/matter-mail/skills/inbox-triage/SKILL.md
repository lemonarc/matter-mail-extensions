---
name: inbox-triage
description: Go through the Matter Mail inbox, sort it into what needs a reply, what to read, and what can be archived, and archive only what the user agrees to. Use when the user asks to triage, clear, sort or catch up on their inbox or email.
argument-hint: "[account or 'unread']"
---

# Inbox triage

Work through the user's inbox with the Matter Mail tools. `$ARGUMENTS` may name an account (email address or nickname) or say `unread`.

1. Call `list_inbox` (pass `account` and `unread_only` if the arguments ask for them; `limit` up to 100). If the user has matters, call `list_matters` too, so you can say which threads belong to one.
2. Open a thread with `get_thread` only when the snippet isn't enough to decide. Pass the thread ID exactly as `list_inbox` gave it (`account/threadID`).
3. Sort every thread into one of:
   - **Needs a reply**: someone is waiting on the user.
   - **To read**: worth the user's attention, no reply needed.
   - **Can go**: newsletters, notifications, receipts, finished conversations.
4. Show the three groups as short lists: sender, subject, and one line on why. Put the most urgent replies first.
5. Ask before changing anything. When the user agrees, call `archive_thread` with the `thread_ids` they approved. Use `trash_thread` only when they ask for delete or trash. If they change their mind, `move_to_inbox` undoes either.
6. For the "Needs a reply" group, offer to draft replies (the `reply-drafts` skill).

Archive, trash and drafts need "Allow drafting and sending" switched on in Matter Mail ▸ Settings ▸ Integrations ▸ AI assistants. If a tool is missing or refused, tell the user where that switch is rather than retrying.

If the Matter Mail tools (`list_inbox`, `get_matter` and so on) aren't available, Matter Mail isn't connected yet: tell the user to open Matter Mail ▸ Settings ▸ Integrations ▸ AI assistants, switch it on, choose Connect… next to Claude Code and run the command it copies, then restart Claude Code. Don't try to reach Matter Mail any other way.
