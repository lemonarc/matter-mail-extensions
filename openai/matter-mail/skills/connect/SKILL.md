---
name: connect
description: Connect this assistant to the Matter Mail app on the user's Mac, or check the connection. Use right after the plugin is installed, when the user asks to set up or connect Matter Mail, or when Matter Mail's tools are missing or say it isn't connected.
---

# Connect Matter Mail

Matter Mail is a mail app for Mac. This plugin talks to it on the same Mac, so Matter Mail needs to be installed and open.

1. Call `connect_matter_mail`.
2. Matter Mail shows a request to connect this assistant, with a short code. Tell the user to check that the code matches the one in the tool's answer (when it gives one) and choose **Allow**.
3. What the tool says next:
   - **Connected**: name the things the user can now ask for (what needs a reply, briefings on their matters, reply drafts) and stop.
   - **Still waiting**: once the user says they chose Allow, call `connect_matter_mail` again to finish.
   - **Isn't answering**: Matter Mail isn't open, or AI assistants is switched off. Ask the user to open Matter Mail, check Settings ▸ Integrations ▸ AI assistants is on, then try again.
   - **Update Matter Mail**: their version is too old for this; they can update from the App Store or with Matter Mail ▸ Check for Updates.
   - **Don't Allow**: say it isn't connected and that they can ask again any time.
4. If the Matter Mail tools still don't appear after it says it's connected, ask the user to start a new conversation.

Drafting, sending and archiving also need "Allow drafting and sending" switched on in Matter Mail ▸ Settings ▸ Integrations ▸ AI assistants. Sending always waits for the user to choose Send in Matter Mail.

Never ask the user for a password, key or code to type into the chat: Matter Mail handles the connection itself.
