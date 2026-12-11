#!/bin/sh
# Starts the Matter Mail bridge with Node.js 18 or later. Apps opened from the Dock often get a short PATH, so look in
# the usual install places too (Homebrew, the Node installer, Volta, fnm, nvm, mise, asdf).
here=$(cd "$(dirname "$0")" && pwd)
works() {
  [ -x "$1" ] && "$1" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' >/dev/null 2>&1
}
for candidate in "$(command -v node 2>/dev/null)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" \
  "$HOME/.local/share/fnm/aliases/default/bin/node" $(ls -r "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null) \
  "$HOME/.local/share/mise/shims/node" "$HOME/.asdf/shims/node"; do
  if [ -n "$candidate" ] && works "$candidate"; then
    exec "$candidate" "$here/bridge.js"
  fi
done
echo "Matter Mail plugin: Node.js 18 or later is needed (https://nodejs.org)." >&2
exit 1
