# Matter Mail for ChatGPT and Codex

The Matter Mail plugin in OpenAI's format: the Matter Mail tools (read, search, matters, drafts, send with approval) and
four skills, for the ChatGPT desktop app and Codex on a Mac with Matter Mail installed.

```
matter-mail/
  plugin.json          manifest, listing text and review test cases (extensions."com.openai")
  mcp.json             the local MCP server: server/start.sh, which runs server/matter-mail-bridge
  server/matter-mail-bridge  signed, notarized universal binary: passes MCP messages to Matter Mail on 127.0.0.1:47831,
                       connects with the user's Allow in Matter Mail (no Node.js needed)
  skills/              connect (onboarding), inbox-triage, reply-drafts, matter-briefing
  assets/              logo.png (512 px) and icon.png (256 px)
bridge/                the bridge's source (main.swift, Foundation only) and build.sh (build, sign, notarize)
test/                  bridge tests against a stand-in Matter Mail (fake-matter-mail.py)
validate.py            checks the package against OpenAI's documented rules
package.sh             validate, test, then zip to dist/matter-mail-<version>.zip
APP-SPEC.md            what the Mac app needs (the /pair connection request, tool annotations)
```

## Connecting

The first time, the plugin has no key. It offers one tool, `connect_matter_mail`. Calling it asks Matter Mail for a connection; Matter Mail shows **Connect Codex to Matter Mail?** and, on Allow, hands the bridge its own key.

- The key is saved in the plugin's data folder (`PLUGIN_DATA`), or `~/.config/matter-mail/assistant-keys.json` when the host doesn't give one, readable by this user only.
- If the connection is removed in Matter Mail's settings, the bridge forgets the key and offers `connect_matter_mail` again.
- `MATTER_MAIL_KEY` and `MATTER_MAIL_PORT` override the key and port for anyone who prefers to set them by hand.

Matter Mail's side (the `/pair` request and the Allow prompt) is in the app from the release after 1.0.13; see [APP-SPEC.md](APP-SPEC.md).

## Build and test

```sh
SIGN_IDENTITY="Developer ID Application: …" NOTARY_KEY_PATH=… NOTARY_KEY_ID=… NOTARY_ISSUER=… \
  ./openai/bridge/build.sh                 # universal binary, signed and notarized
node --test openai/test/bridge.test.mjs   # 11 tests against the binary, needs python3
./openai/package.sh                        # validate + test + zip
```

## Try it locally

This repo has a marketplace file for the ChatGPT desktop app and Codex (`.agents/plugins/marketplace.json`):

```sh
codex plugin marketplace add lemonarc/matter-mail-extensions
```

Then restart the ChatGPT desktop app and install Matter Mail from that marketplace in the Plugins directory.

## Submitting to OpenAI's directory

Local MCP plugins are only accepted from organisations OpenAI has allowlisted. Lemon Arc's request (organisation `org-0fMOg4nGaGkbtDxtrb1g3nhC`) is with OpenAI support. Once it's approved:

1. In [platform.openai.com/plugins](https://platform.openai.com/plugins), choose **Create plugin** ▸ **Skills only** ▸ **Upload ZIP**, and upload `dist/matter-mail-<version>.zip`.
2. In **Review details**, add the demo video URL and reviewer access: a test mail account already signed in to Matter Mail on a Mac.
3. Submit for review, then publish once it's approved.
