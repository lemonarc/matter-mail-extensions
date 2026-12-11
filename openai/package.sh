#!/bin/sh
# Builds the ZIP for the OpenAI plugin portal (platform.openai.com/plugins): checks the package, runs the bridge tests,
# then zips openai/matter-mail with plugin.json at the archive root. Output: openai/dist/matter-mail-<version>.zip
set -eu
here=$(cd "$(dirname "$0")" && pwd)
plugin="$here/matter-mail"
python3 -I "$here/validate.py" "$plugin"
node --test "$here/test/bridge.test.mjs" >/dev/null
version=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$plugin/plugin.json")
mkdir -p "$here/dist"
out="$here/dist/matter-mail-$version.zip"
rm -f "$out"
(cd "$plugin" && COPYFILE_DISABLE=1 zip -q -X -r "$out" . -x '.*' -x '*/.*')
unzip -l "$out"
echo "Built $out"
