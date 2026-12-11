#!/bin/sh
# Starts the Matter Mail bridge (a signed, notarized universal binary built from openai/bridge/main.swift).
# Launched through sh because the plugin docs only promise ${PLUGIN_ROOT} in a server's args, not its command.
exec "$(cd "$(dirname "$0")" && pwd)/matter-mail-bridge" "$@"
